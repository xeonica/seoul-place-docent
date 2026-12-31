#!/usr/bin/env python3
"""서울 도슨트 공개자료 수집기 (표준 라이브러리만 사용)

쓰는 법
  python3 collect.py khs       # 국가유산청: 서울 국가유산 목록 (키 없음)
  python3 collect.py kowiki    # 한국어 위키백과: 공식 덤프에서 서울 좌표가 있는 문서 제목 (키 없음)
  python3 collect.py datagokr  # 공공데이터포털: 로그인 없이 받는 서울 역사 파일 (키 없음)
  python3 collect.py commons   # 위키미디어 공용: 공식 덤프에서 서울 좌표가 있는 파일 이름과 좌표 (키 없음)
  python3 collect.py wiki --lang en   # 다른 언어 위키백과: 공식 덤프에서 서울 문서 제목과 머리글 (키 없음)
  python3 collect.py wikidata  # 위키데이터: 공식 덤프에서 서울 항목 (키 없음)
  python3 collect.py osm       # 오픈스트리트맵: 남한 추출본에서 서울 유적·기념물 (키 없음, osmium 필요)
  python3 collect.py seoul --dataset 서비스이름   # 열린데이터광장 (환경변수 SEOUL_OPENDATA_KEY)
결과는 out/<출처>.ndjson 에 이어 쓰고, 다시 실행하면 이미 받은 쪽은 건너뜁니다.
robots.txt가 막으면 받지 않습니다. 이미지와 본문은 받지 않고 목록 정보만 받습니다.
키는 환경변수로만 읽고, 파일이나 화면에 적지 않습니다.
"""
import base64
import argparse, bz2, datetime, gzip, html, http.client, io, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request, urllib.robotparser
import xml.etree.ElementTree as ET

UA = 'seoul-docent-collector/1.0 (metadata only)'
OUT = 'out'
WAIT = 1.0
TODAY = datetime.date.today().isoformat()
KHS = 'https://www.khs.go.kr/cha/SearchKindOpenapiList.do'
KHS_KIND = {'11': '국보', '12': '보물', '13': '사적', '15': '명승', '16': '천연기념물', '17': '국가무형유산', '18': '국가민속문화유산',
            '21': '시도유형문화유산', '22': '시도무형유산', '23': '시도기념물', '24': '시도민속문화유산', '31': '문화유산자료', '79': '국가등록문화유산'}
_robots = {}


def allowed(url):
    p = urllib.parse.urlsplit(url)
    host = f'{p.scheme}://{p.netloc}'
    if host not in _robots:
        rp = urllib.robotparser.RobotFileParser()
        try:
            req = urllib.request.Request(host + '/robots.txt', headers={'User-Agent': UA})
            rp.parse(urllib.request.urlopen(req, timeout=20).read().decode('utf-8', 'replace').splitlines())
        except urllib.error.HTTPError as e:
            rp.parse([] if e.code in (404, 410) else ['User-agent: *', 'Disallow: /'])
        except OSError as e:
            sys.exit(f'{host} 에 접속하지 못했습니다: {type(e).__name__}')
        _robots[host] = rp
    return _robots[host].can_fetch(UA, url)


def get(url, hide=None, accept='*/*', raw=False):
    show = url.replace(hide, '***') if hide else url
    if not allowed(url):
        sys.exit(f'robots.txt가 막아 받지 않습니다: {show}')
    for n in range(4):
        time.sleep(WAIT * (2 ** n))
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': accept})
            body = urllib.request.urlopen(req, timeout=120).read()
            return body if raw else body.decode('utf-8', 'replace')
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                sys.exit(f'출처가 거절했습니다({e.code}). 우회하지 않고 멈춥니다: {show}')
        except OSError:
            pass
    sys.exit(f'네 번 시도했지만 받지 못했습니다: {show}')


def done_pages(name):
    p = f'{OUT}/{name}.done'
    return set(open(p).read().split()) if os.path.exists(p) else set()


def save(name, page, rows):
    os.makedirs(OUT, exist_ok=True)
    with open(f'{OUT}/{name}.ndjson', 'a', encoding='utf-8') as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + '\n')
    with open(f'{OUT}/{name}.done', 'a') as f:
        f.write(page + '\n')
    print(f'{name} {page}: {len(rows)}건')


def row(**k):
    return {**dict(record_type='PLACE', collected_at=TODAY, reliability_tier='공공·학술기관'), **k}


def parse_khs(xml):
    root = ET.fromstring(xml.strip())
    rows = []
    for it in root.iter('item'):
        g = lambda t: (it.findtext(t) or '').strip()
        if not g('ccbaAsno'):
            continue
        lat, lon = float(g('latitude') or 0), float(g('longitude') or 0)
        q = f"ccbaKdcd={g('ccbaKdcd')}&ccbaAsno={g('ccbaAsno')}&ccbaCtcd={g('ccbaCtcd')}"
        rows.append(row(title=g('ccbaMnm1'), gu=g('ccsiName'), lat=lat or None, lon=lon or None,
                        institution_record_id=f"{g('ccbaKdcd')}-{g('ccbaAsno')}", source_institution='국가유산청',
                        source_url='https://www.khs.go.kr/cha/SearchKindOpenapiDt.do?' + q,
                        note=KHS_KIND.get(g('ccbaKdcd'), '') + (' · 지정 해제' if g('ccbaCncl') == 'Y' else ''),
                        rights_raw='이용조건 미확인', rights_class='미확인'))
    return int(root.findtext('totalCnt') or 0), rows


def khs():
    done = done_pages('khs')
    for kd in KHS_KIND:
        page, total = 1, None
        while total is None or (page - 1) * 100 < total:
            tag = f'{kd}-{page}'
            if tag in done and total is None and page == 1:
                pass  # 전체 건수를 알아야 하므로 첫 쪽은 다시 읽고 저장만 건너뜀
            elif tag in done:
                page += 1
                continue
            total, rows = parse_khs(get(f'{KHS}?ccbaCtcd=11&ccbaKdcd={kd}&pageUnit=100&pageIndex={page}'))
            if tag not in done:
                save('khs', tag, rows)
            page += 1


TUPLE = re.compile(r"\(((?:[^()']|'(?:[^'\\]|\\.)*')*)\)")
FIELD = re.compile(r"'((?:[^'\\]|\\.)*)'|([^,']+)")


def sql_rows(blob):
    # 위키미디어 덤프의 INSERT 줄을 한 행씩 읽음
    # (덤프 도구에 따라 INSERT 한 줄에 다 있거나 행마다 줄이 나뉨)
    for line in gzip.decompress(blob).decode('utf-8', 'replace').split('\n'):
        if line.startswith(('INSERT INTO', '(')):
            for t in TUPLE.finditer(line, line.index('VALUES') if line[0] == 'I' else 0):
                yield [re.sub(r'\\(.)', r'\1', m[1]) if m[1] is not None else m[2] for m in FIELD.finditer(t[1])]


def columns(blob):
    out = []
    for line in gzip.decompress(blob).decode('utf-8', 'replace').splitlines():
        m = re.match(r'\s+`(\w+)`', line)
        if m:
            out.append(m[1])
        elif out:
            return out


def seoul_points(geo):
    gc, pos = columns(geo), {}
    for r in sql_rows(geo):
        d = dict(zip(gc, r))
        if d['gt_globe'] != 'earth' or d['gt_primary'] != '1' or 'NULL' in (d['gt_lat'], d['gt_lon']):
            continue
        y, x = float(d['gt_lat']), float(d['gt_lon'])
        if 37.41 <= y <= 37.72 and 126.75 <= x <= 127.20:
            pos[d['gt_page_id']] = (y, x, d.get('gt_type', ''))
    return pos


GU = '종로|중|용산|성동|광진|동대문|중랑|성북|강북|도봉|노원|은평|서대문|마포|양천|강서|구로|금천|영등포|동작|관악|서초|강남|송파|강동'
IN_SEOUL = re.compile(rf'서울(?:특별시|시)?\s*(?:{GU})구[^.]{{0,60}}?(?:있는|있던|있었던|위치|소재|세워진|건립)')
DATE = re.compile(r'\|\s*(설립|설립일|개교|개교일|건립|건축|건축년도|준공|준공일|완공|완공일|개관|개관일|개업|개업일|창건|창건년대|착공|개장|개장일|개통|개통일|제작시기|시대)\s*=\s*([^\n|]*\d{3,4}[^\n|]*)')


def plain(t):
    # 위키 문법을 걷어내고 글만 남김
    t = re.sub(r'<!--.*?-->|<ref[^>/]*/>|<ref.*?</ref>|<(?:gallery|math|timeline).*?</\w+>', '', t, flags=re.S)
    for _ in range(8):
        n = re.sub(r'\{\{[^{}]*\}\}|\{\|[^{}]*?\|\}', '', t, flags=re.S)
        if n == t:
            break
        t = n
    t = re.sub(r'\[\[(?:파일|File|그림|Image|분류|Category):(?:[^\[\]]|\[\[[^\[\]]*\]\])*\]\]', '', t)
    t = re.sub(r'\[\[(?:[^\[\]|]*\|)?([^\[\]|]*)\]\]', r'\1', t)
    t = re.sub(r'\[https?://\S+ ?([^\]]*)\]', r'\1', t)
    return re.sub(r"'{2,}|<[^>]+>|__\w+__", '', t)


def lead(t):
    out = ''
    for line in plain(t[:20000]).split('\n'):
        line = line.strip()
        if line.startswith('=='):
            break
        if len(line) > 15 and line[0] not in '|{}*#:;!':
            out += ' ' + line
        if len(out) > 400:
            break
    out = re.sub(r'\(\s*[,;·]*\s*\)', '', html.unescape(out)).strip()
    return out if len(out) <= 500 else out[:500].rsplit(' ', 1)[0] + '…'


def wiki_pages(stream):
    buf = []
    for line in stream:
        if '<page>' in line:
            buf = []
        buf.append(line)
        if '</page>' in line:
            yield ''.join(buf)


def parse_kowiki(pos, stream):
    rows, n = [], 0
    for pg in wiki_pages(stream):
        n += 1
        if '<ns>0</ns>' not in pg or '<redirect ' in pg:
            continue
        pid = re.search(r'<id>(\d+)</id>', pg)[1]
        if pid not in pos and '서울' not in pg:
            continue
        m = re.search(r'<text[^>]*>(.*)</text>', pg, re.S)
        text = html.unescape(m[1]) if m else ''
        intro = lead(text)
        if pid not in pos and not IN_SEOUL.search(intro[:300]):
            continue
        y, x, kind = pos.get(pid, (None, None, ''))
        d = DATE.search(text[:8000])
        title = html.unescape(re.search(r'<title>(.*?)</title>', pg)[1])
        rows.append(row(title=title, summary=intro, lat=y, lon=x, note='' if kind == 'NULL' else kind,
                        event_date_raw=re.sub(r'\s+', ' ', re.sub(r'\{\{.*', '', plain(d[2]))).strip()[:60] if d else '', date_type=d[1] if d else '',
                        institution_record_id=pid, source_institution='한국어 위키백과', reliability_tier='위키·OSM',
                        source_url='https://ko.wikipedia.org/wiki/' + urllib.parse.quote(title.replace(' ', '_')),
                        rights_raw='CC BY-SA 4.0', rights_class='CC BY/BY-SA'))
    print(f'서울 좌표 {len(pos)}개, 읽은 문서 {n}개, 담은 문서 {len(rows)}건')
    return rows


def kowiki():
    base = 'https://dumps.wikimedia.org/kowiki/latest/kowiki-latest-'
    pos = seoul_points(get(base + 'geo_tags.sql.gz', raw=True))
    url = base + 'pages-articles.xml.bz2'
    if not allowed(url):
        sys.exit('robots.txt가 막아 받지 않습니다')
    res = urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': UA}), timeout=120)
    with bz2.open(res, 'rt', encoding='utf-8', errors='replace') as f:
        save('kowiki', 'all', parse_kowiki(pos, f))


DATAGOKR = '15052362 15122380 15134920 15122771 15052363'.split()


# 2026-12-31 이름 찾기에서 고른 서울 역사·장소 파일 (개인 이름이 있을 수 있는 시민제안 목록은 뺌)
DATAGOKR2 = ('15032299 15036739 15040337 15044236 15044258 15051813 15051834 15061298 15071486 15071907 15071909 15083760 15083933 15083935 '
             '15099074 15099076 15099090 15099124 15099136 15099137 15099172 15099176 15099181 15099190 15099258 15099299 15099612 15103089 '
             '15109189 15111281 15111289 15115394 15115399 15119332 15122378 15125693 15125711 15125734 15125735 15125822 15125828 15133277 '
             '15134262 15134339 15134702 15134917 15134936 15134940 15136724 15136836 15145646 15146090 15146124 15146150 15146168 15147573 '
             '15148755 15153881 15154792 15155298 15157887 15167280 15167298 15167314 15167792 15167866 15177204 15177336 15178578').split()


def datagokr(part=None):
    # 화면의 '다운로드' 단추와 같은 순서: 파일 번호를 묻고, 그 번호로 받음. 로그인이 필요한 파일은 받지 않음
    os.makedirs(OUT, exist_ok=True)
    host = 'https://www.data.go.kr'
    k, n = map(int, (part or '0/1').split('/'))
    for i in (DATAGOKR2 if part else DATAGOKR)[k::n]:
        try:
            text = html.unescape(get(f'{host}/data/{i}/fileData.do'))
            plain = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>|<!--.*?-->', ' ', text))
            print('@@dgmeta', i, (re.search(r'<title>([^<]*)', text) or ['', ''])[1].strip()[:80], '|', [plain[m.start():m.start() + 70] for m in list(re.finditer('이용허락범위|전체 행|제공형태', plain))[:4]])
            uddi = re.search(r'name="publicDataDetailPk" value="(uddi:[\w-]+)"', text)[1]
            ans = get(f'{host}/tcs/dss/selectFileDataDownload.do?publicDataPk={i}&publicDataDetailPk={uddi}')
            j = json.loads(ans)
            fid = str(j.get('atchFileId') or '')
            if not re.fullmatch(r'\w+', fid):
                continue
            body = get(f"{host}/cmm/cmm/fileDownload.do?atchFileId={fid}&fileDetailSn={int(j.get('fileDetailSn') or 1)}&insertDataPrcus=N", raw=True)
        except (SystemExit, ValueError, TypeError) as e:
            print(i, '받지 못함', e)
            continue
        print('@@dgmeta', i, len(body), '바이트', body[:4])
        if body[:2] == b'PK' and len(body) < 2_000_000:
            open(f'{OUT}/{i}.b64', 'wb').write(base64.encodebytes(body))
        elif len(body) < (6_000_000 if part else 30_000_000):
            open(f'{OUT}/{i}.bin', 'wb').write(body)


SEOUL_OA = 'OA-15446 OA-15447 OA-22128 OA-22132 OA-12036 OA-13092 OA-22843'.split()


def sheet_rows(text):
    # 표 화면의 응답은 이름에 따옴표가 없는 JSON 꼴이라 이름:"값" 짝으로 읽음
    rows = []
    for m in re.finditer(r'(\{)|(\w+):(?:"((?:[^"\\]|\\.)*)"|([^",{}\[\]]*))', text[text.index('list:') + 5:], re.S):
        if m[1]:
            rows.append({})
        elif rows:
            rows[-1][m[2]] = re.sub(r'\\(.)', lambda x: {'n': '\n', 't': ' ', 'r': ''}.get(x[1], x[1]), m[3] if m[3] is not None else m[4])
    rows = [r for r in rows if r]
    return rows


def seoulfile(oa, t):
    # 파일 목록의 내려받기 단추와 같은 요청. 가장 새 파일 하나만 받음
    form = re.search(r'<form name="frmFile".*?</form>', t, re.S)
    inf = (re.search(r'name="infSeq" value="(\d*)"', form[0] if form else '') or ['', ''])[1]
    files = re.findall(r"""title="([^"]+)" onclick="javascript:downloadFile\('(\d+)'\)""", t)
    print(oa, '파일', files[:5])
    url = 'https://datafile.seoul.go.kr/bigfile/iot/inf/nio_download.do?&useCache=false'
    if not files or not allowed(url):
        return
    time.sleep(WAIT)
    data = urllib.parse.urlencode(dict(infId=oa, seqNo='', seq=files[0][1], infSeq=inf)).encode()
    try:
        body = urllib.request.urlopen(urllib.request.Request(url, data, {'User-Agent': UA}), timeout=60).read()
    except OSError as e:
        print(oa, '받지 못함', e)
        return
    print(oa, len(body), '바이트')
    if 0 < len(body) < 6_000_000:
        os.makedirs(OUT, exist_ok=True)
        open(f'{OUT}/{oa}.b64', 'wb').write(base64.encodebytes(body))


def seoulsheet(only=None):
    # 열린데이터광장 데이터 화면의 표(로그인·인증키 없이 누구나 보는 화면)를 천 줄씩 읽음
    for oa in re.findall(r'OA-\d+', only or '') or SEOUL_OA:
        try:
            t = html.unescape(get(f'https://data.seoul.go.kr/dataList/{oa}/S/1/datasetView.do'))
            name = (re.search(r'og:title" content="([^"]*)', t) or ['', ''])[1]
            plain = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>|<!--.*?-->', ' ', t))
            print(oa, name, '|', [plain[m.start():m.start() + 120] for m in list(re.finditer('이용허락|저작권|라이선스|제3저작권', plain))[:3]])
            # 천 줄씩 달라고 해도 쪽 번호는 백 줄 단위라 열 쪽씩 건너뜀
            page, total, got, v = 1, 1, 0, ''
            while (page - 1) * 100 < total:
                try:
                    v = get(f'https://data.seoul.go.kr/dataList/dataView.do?onepagerow=1000&srvType=S&infId={oa}&serviceKind=1&pageNo={page}')
                except SystemExit as e:
                    print(oa, e)
                    v = ''
                total = min(int((re.search(r'totalCount: ?(\d+)', v) or [0, 0])[1]), 60000)
                rows = sheet_rows(v) if 'list:' in v else []
                if not rows:
                    print(oa, '표 없음', re.sub(r'\s+', ' ', v)[:200])
                    seoulfile(oa, t)
                    break
                save(oa, str(page), [dict(dataset=name, raw=r) for r in rows])
                got += len(rows)
                page += 10
            print(oa, '행', got, re.findall(r'totalCount: ?\d+', v)[:1])
        except SystemExit as e:
            print(oa, e)


def seoulsearch():
    # 열린데이터광장에서 역사 관련 데이터 이름 찾기
    seen = {}
    for w in '보호수 동상 기념비 조형물 공공미술 오래가게 전통시장 사찰 궁궐 항공사진 옛지도 도로명 설화 문학 촬영지 근대 종교시설 노포 향토 고개 우물 다리 교량 시장 극장 공원 명소 스토리 도보해설 관광명소'.split():
        try:
            t = html.unescape(get('https://data.seoul.go.kr/dataList/datasetList.do?searchValue=' + urllib.parse.quote(w)))
        except SystemExit as e:
            print(w, e)
            continue
        for oa, n in re.findall(r'(OA-\d+)[^<>]*>\s*(?:<[^>]+>\s*)*([^<>]{4,80})', t):
            seen.setdefault(oa, n.strip())
        print('@@search', w, len(t), len(seen))
    for oa, n in seen.items():
        print('@@search', oa, n)


def seoul(name):
    key = os.environ.get('SEOUL_OPENDATA_KEY') or sys.exit('환경변수 SEOUL_OPENDATA_KEY가 없습니다.')
    if not re.fullmatch(r'\w+', name or ''):
        sys.exit('--dataset 에 열린데이터광장 서비스 이름을 적어 주세요.')
    done, start = done_pages('seoul_' + name), 1
    while True:
        # 이 주소는 http만 지원해 키가 암호화되지 않은 채 전송됩니다. 공용 와이파이에서는 실행하지 마세요.
        j = json.loads(get(f'http://openapi.seoul.go.kr:8088/{key}/json/{name}/{start}/{start + 999}/', hide=key))
        if name not in j:
            sys.exit('응답 오류: ' + str(j.get('RESULT', {}).get('MESSAGE', '알 수 없음')))
        if str(start) not in done:
            save('seoul_' + name, str(start), [dict(source_institution='서울 열린데이터광장', dataset=name, collected_at=TODAY, raw=r) for r in j[name].get('row', [])])
        start += 1000
        if start > int(j[name]['list_total_count']):
            break



PROBE = '''https://dumps.wikimedia.org/commonswiki/latest/commonswiki-latest-geo_tags.sql.gz
https://dumps.wikimedia.org/commonswiki/latest/commonswiki-latest-page.sql.gz
https://dumps.wikimedia.org/enwiki/latest/enwiki-latest-pages-articles-multistream-index.txt.bz2
https://dumps.wikimedia.org/wikidatawiki/latest/wikidatawiki-latest-geo_tags.sql.gz
https://dumps.wikimedia.org/wikidatawiki/latest/wikidatawiki-latest-page.sql.gz
https://www.wikidata.org/wiki/Special:EntityData/Q8684.json
https://download.geofabrik.de/asia/south-korea-latest.osm.pbf
https://www.data.go.kr/tcs/dss/selectDataSetList.do?dType=FILE&keyword=%EC%84%9C%EC%9A%B8&perPage=10&currentPage=1
https://museum.seoul.go.kr/archive/archiveNew/NR_archiveList.do?ctgryId=CTGRY743&type=A
https://encykorea.aks.ac.kr/Article/Search/%EC%84%9C%EC%9A%B8
https://futureheritage.seoul.go.kr/web/investigate/HeritageInvestigateList.do
https://archives.seoul.go.kr/robots.txt
https://www.emuseum.go.kr/main
https://contents.history.go.kr/front
https://db.history.go.kr/
https://www.heritage.go.kr/main/
https://www.kocis.go.kr/
https://korean.visitseoul.net/attractions
https://www.nfm.go.kr/
https://sculture.seoul.go.kr/
https://love.seoul.go.kr/
https://theme.archives.go.kr/next/seoul/viewMain.do
https://www.nl.go.kr/newspaper/
https://www.nl.go.kr/NL/contents/N20103000000.do
https://parks.seoul.go.kr/
https://culture.seoul.go.kr/
https://www.seoulstory.kr/
https://www.sisul.or.kr/
https://nationaltrust.or.kr/
https://www.kogl.or.kr/recommend/recommendDivList.do
https://archive.much.go.kr/
https://www.much.go.kr/
https://www.krpia.co.kr/
https://seoulsolution.kr/
https://webzine.kf.or.kr/
https://www.ngii.go.kr/
https://www.si.re.kr/
https://opengov.seoul.go.kr/
https://lib.seoul.go.kr/
https://www.sen.go.kr/
https://www.schoolinfo.go.kr/'''.split()


def probe():
    # 새 출처가 자동 수집을 허용하는지와 응답하는지만 봄
    for u in PROBE:
        try:
            ok = allowed(u)
        except SystemExit as e:
            print('@@probe', u, e)
            continue
        if not ok:
            print('@@probe', u, 'robots 막음')
            continue
        time.sleep(WAIT)
        try:
            r = urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': UA, 'Range': 'bytes=0-60000'}), timeout=40)
            b = r.read(60000)
            t = re.search(rb'<title[^>]*>(.*?)</title>', b, re.S)
            print('@@probe', u, r.status, r.headers.get('Content-Range') or r.headers.get('Content-Length'), t and t[1].decode('utf-8', 'replace').strip()[:80])
        except OSError as e:
            print('@@probe', u, type(e).__name__, e)


GU25 = [g + '구' for g in GU.split('|')]
WORDS = '문화재 문화유산 유적 역사 유래 지명 표석 전통시장 기념비 동상 조형물 공원 도서관 박물관 관광지 명소 골목 보호수 향토유산 미래유산 연혁 사찰 종교시설 도로명 교량 사진 문화시설 옛길 둘레길 스토리'.split()


def datagokrsearch(part='0/1'):
    # 공공데이터포털에서 서울 25개 구와 역사 낱말로 파일데이터 이름 찾기 (목록 화면만 읽음)
    k, n = map(int, part.split('/'))
    qs = [f'{g} {w}' for g in ['서울'] + GU25 for w in WORDS][k::n]
    seen = {}
    for q in qs:
        u = 'https://www.data.go.kr/tcs/dss/selectDataSetList.do?dType=FILE&currentPage=1&perPage=40&keyword=' + urllib.parse.quote(q)
        try:
            t = html.unescape(get(u))
        except SystemExit as e:
            print(q, e)
            continue
        for i, name in re.findall(r'href="/data/(\d+)/fileData\.do[^"]*"[^>]*>(.*?)</a>', t, re.S):
            name = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', name)).strip()
            if len(name) > 3:
                seen.setdefault(i, name)
        print('@@dgs', q, len(t), len(seen))
    for i, name in seen.items():
        print('@@dg', i, name)


DUMPS = 'https://dumps.wikimedia.org/'


class Resume(io.RawIOBase):
    # 큰 공식 덤프를 저장하지 않고 읽음. 중간에 끊기면 끊긴 자리부터 이어 받음
    def __init__(self, url):
        self.url, self.pos, self.size, self.r = url, 0, None, None

    def readable(self):
        return True

    def open(self):
        r = urllib.request.urlopen(urllib.request.Request(self.url, headers={'User-Agent': UA, 'Range': f'bytes={self.pos}-'}), timeout=120)
        c = r.headers.get('Content-Range')
        size = int(c.rsplit('/', 1)[1]) if c else int(r.headers.get('Content-Length') or 0)
        if self.size not in (None, size) or (self.pos and not c):
            sys.exit('받는 도중 원본이 바뀌어 멈춥니다: ' + self.url)
        self.size, self.r = size, r

    def readinto(self, b):
        for n in range(8):
            try:
                if self.r is None:
                    self.open()
                d = self.r.read(len(b))
                if d or self.pos >= self.size:
                    b[:len(d)] = d
                    self.pos += len(d)
                    return len(d)
            except urllib.error.HTTPError as e:
                if e.code in (401, 403, 404):
                    sys.exit(f'출처가 거절했습니다({e.code}): {self.url}')
            except (OSError, http.client.HTTPException) as e:
                print('이어 받기', self.pos, type(e).__name__, flush=True)
            self.r = None
            time.sleep(5 * 2 ** n)
        sys.exit('여러 번 이어 받았지만 끝내지 못했습니다: ' + self.url)


def stream(url):
    if not allowed(url):
        sys.exit('robots.txt가 막아 받지 않습니다: ' + url)
    return io.BufferedReader(Resume(url), 1 << 20)


def geo_ids(wiki):
    # geo_tags 덤프에서 서울 네모 안에 든 문서 번호와 좌표. 큰 덤프라 줄 단위로 읽음
    cols, pos = [], {}
    pat = re.compile(rb"\((\d+),(\d+),'earth',([01]),(-?[\d.]+),(-?[\d.]+),([^,]*),((?:'(?:[^'\\]|\\.)*'|NULL))")
    with gzip.open(stream(f'{DUMPS}{wiki}/latest/{wiki}-latest-geo_tags.sql.gz')) as f:
        for line in f:
            if not cols or cols[-1] != ')':
                m = re.match(rb'\s+`(\w+)`', line)
                if m:
                    cols.append(m[1].decode())
                elif cols:
                    print(wiki, cols)
                    cols.append(')')
            for m in pat.finditer(line):
                y, x = float(m[4]), float(m[5])
                if 37.41 <= y <= 37.72 and 126.75 <= x <= 127.20 and (m[3] == b'1' or int(m[2]) not in pos):
                    pos[int(m[2])] = (y, x)
    print(wiki, '서울 좌표', len(pos), flush=True)
    return pos


def commons():
    # 위키미디어 공용: 공식 덤프에서 서울 좌표가 있는 파일의 이름과 좌표만 (사진은 받지 않음)
    pos, out, n = geo_ids('commonswiki'), [], 0
    pat = re.compile(rb"\((\d+),6,'((?:[^'\\]|\\.)*)',")
    with gzip.open(stream(DUMPS + 'commonswiki/latest/commonswiki-latest-page.sql.gz')) as f:
        for line in f:
            for m in pat.finditer(line):
                if int(m[1]) in pos:
                    t = re.sub(r'\\(.)', r'\1', m[2].decode('utf-8', 'replace'))
                    y, x = pos[int(m[1])]
                    out.append([t, y, x])
            n += 1
            if n % 2000 == 0:
                print(n, len(out), flush=True)
    os.makedirs(OUT, exist_ok=True)
    with open(f'{OUT}/commons.ndjson', 'w', encoding='utf-8') as f:
        for r in out:
            f.write(json.dumps(r, ensure_ascii=False) + '\n')
    print('commons', len(out))


def wikiindex(wiki):
    # 여러 조각으로 나뉜 색인 이름을 목록 화면에서 읽음
    t = get(f'{DUMPS}{wiki}/latest/')
    names = sorted(set(re.findall(wiki + r'-latest-pages-articles-multistream-index\d*\.txt(?:-p\d+p\d+)?\.bz2', t)))
    parts = [n for n in names if re.search(r'index\d', n)] or names
    print(wiki, '색인', len(parts), flush=True)
    return parts


def blocks(wiki, ids):
    # 색인에서 필요한 문서가 든 묶음의 시작과 끝을 찾음
    for part in wikiindex(wiki):
        want, prev, hit = [], None, False
        with bz2.open(stream(f'{DUMPS}{wiki}/latest/{part}'), 'rb') as f:
            for line in f:
                a, b, _ = line.split(b':', 2)
                if a != prev:
                    if hit:
                        want.append((int(prev), int(a) - 1))
                    prev, hit = a, False
                hit = hit or int(b) in ids
        if hit:
            want.append((int(prev), ''))
        print(part, '묶음', len(want), flush=True)
        yield part.replace('-index', '').replace('.txt', '.xml'), want


def pages_of(wiki, ids):
    for name, want in blocks(wiki, ids):
        for a, b in want:
            body = b''
            for n in range(5):
                try:
                    time.sleep(0.1 + 5 * n)
                    r = urllib.request.Request(f'{DUMPS}{wiki}/latest/{name}', headers={'User-Agent': UA, 'Range': f'bytes={a}-{b}'})
                    body = bz2.decompress(urllib.request.urlopen(r, timeout=120).read())
                    break
                except (OSError, ValueError, http.client.HTTPException) as e:
                    print(name, a, type(e).__name__, flush=True)
            for pg in body.decode('utf-8', 'replace').split('<page>')[1:]:
                m = re.search(r'<id>(\d+)</id>', pg)
                if m and int(m[1]) in ids and '<ns>0</ns>' in pg and '<redirect ' not in pg:
                    t = re.search(r'<text[^>]*>(.*)</text>', pg, re.S)
                    yield int(m[1]), html.unescape(re.search(r'<title>(.*?)</title>', pg)[1]), html.unescape(t[1]) if t else ''


def wiki(lang):
    # 다른 언어 위키백과: 서울 좌표가 있는 문서의 제목과 머리글
    name = lang + 'wiki'
    pos, rows = geo_ids(name), []
    for pid, title, text in pages_of(name, pos):
        ko = re.search(r'\{\{(?:lang|Lang|langx|Korean|ko|Infobox Korean name)[^{}]{0,200}?([가-힣][가-힣0-9 ·()]{1,40})', text[:6000])
        d = re.search(r'\|\s*(established|founded|opened|built|completion_date|completed|start_date|opening_date|opened_date|construction_start_date|inaugurated_date)\s*=\s*([^\n|]*(?:\{\{[^{}]*\}\})?[^\n|]*\d{4}[^\n|]*)', text[:8000])
        rows.append(row(title=title, ko=ko[1].strip() if ko else '', summary=lead(text), lat=pos[pid][0], lon=pos[pid][1], lang=lang, date_type=d[1] if d else '',
                        event_date_raw=re.sub(r'\s+', ' ', d[2])[:80] if d else '', institution_record_id=str(pid),
                        source_url=f'https://{lang}.wikipedia.org/wiki/' + urllib.parse.quote(title.replace(' ', '_'))))
    save(name, 'all', rows)


def wikidata():
    # 위키데이터(CC0): 서울 좌표가 있는 항목의 이름, 종류, 생긴 때. 질의 서버 대신 공식 덤프만 씀
    pos, rows = geo_ids('wikidatawiki'), []
    keep = 'P31 P571 P1619 P580 P576 P582 P3999 P84 P149 P1435 P18 P373 P6375 P131 P138 P1448 P793 P585 P5507 P9695'.split()
    for pid, title, text in pages_of('wikidatawiki', pos):
        try:
            j = json.loads(text)
        except ValueError:
            continue
        lab = j.get('labels') or {}
        des = j.get('descriptions') or {}
        cl = j.get('claims') or {}
        c = {}
        for p in keep:
            v = [s.get('mainsnak', {}).get('datavalue', {}).get('value') for s in (cl.get(p) if isinstance(cl, dict) else None) or []]
            v = [(x.get('id') or x.get('time') or x.get('text') or '') if isinstance(x, dict) else x for x in v if x]
            if v:
                c[p] = v[:4]
        pick = lambda d: {k: d[k]['value'] for k in ('ko', 'en', 'ja', 'zh', 'mul') if isinstance(d, dict) and k in d}
        ali = [a['value'] for a in ((j.get('aliases') or {}).get('ko') if isinstance(j.get('aliases'), dict) else None) or []][:5]
        rows.append(dict(q=title, lat=pos[pid][0], lon=pos[pid][1], label=pick(lab), desc=pick(des), alias=ali, c=c,
                         ko=((j.get('sitelinks') or {}).get('kowiki') or {}).get('title', '') if isinstance(j.get('sitelinks'), dict) else ''))
    save('wikidata', 'all', rows)


def osm():
    # 오픈스트리트맵(ODbL): 남한 공식 추출본에서 서울의 유적·기념물·생긴 때가 적힌 것
    import subprocess
    url = 'https://download.geofabrik.de/asia/south-korea-latest.osm.pbf'
    with open('/tmp/kr.pbf', 'wb') as f, stream(url) as r:
        while b := r.read(1 << 20):
            f.write(b)
    run = lambda *a: subprocess.run(a, check=True)
    run('osmium', 'extract', '-b', '126.75,37.41,127.20,37.72', '/tmp/kr.pbf', '-o', '/tmp/s.pbf')
    run('osmium', 'tags-filter', '/tmp/s.pbf', 'nwr/historic', 'nwr/heritage', 'nwr/memorial', 'nwr/start_date', 'nwr/old_name', 'nwr/old_name:ko', 'nwr/opening_date', 'nwr/was:name',
        'nwr/tourism=museum,artwork,attraction,gallery', 'nwr/amenity=place_of_worship,marketplace,theatre,library', 'nwr/inscription', 'nwr/man_made=bridge,tower,obelisk', 'nwr/wikipedia', 'nwr/wikidata', '-o', '/tmp/f.pbf')
    run('osmium', 'export', '/tmp/f.pbf', '-u', 'type_id', '-f', 'geojsonseq', '--geometry-types=point,polygon,linestring', '-o', '/tmp/f.json')
    rows = []
    for line in open('/tmp/f.json', encoding='utf-8'):
        g = json.loads(line.strip('\x1e\n '))
        p = g['properties']
        if not (p.get('name') or p.get('name:ko') or p.get('inscription')):
            continue
        c = g['geometry']['coordinates']
        while isinstance(c[0][0] if isinstance(c[0], list) else c[0], list):
            c = c[0]
        pt = c if not isinstance(c[0], list) else [sum(q[0] for q in c) / len(c), sum(q[1] for q in c) / len(c)]
        rows.append(dict(id=g.get('id'), lat=round(pt[1], 6), lon=round(pt[0], 6), tags={k: v for k, v in p.items() if not re.match(r'name:(?!ko|en$|hanja|ko-Hani)|source|building:levels|contact|payment|opening_hours|phone|website|wheelchair|email', k)}))
    save('osm', 'all', rows)


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('source', choices=['khs', 'kowiki', 'datagokr', 'seoulsheet', 'seoulsearch', 'seoul', 'probe', 'datagokrsearch', 'osm', 'commons', 'wiki', 'wikidata'])
    ap.add_argument('--dataset')
    ap.add_argument('--show', action='store_true', help='받은 목록을 실행 기록에도 적기')
    ap.add_argument('--part', default='0/1', help='나눠 받기: 몇 번째/몇 등분')
    ap.add_argument('--lang', default='en', choices=['en', 'ja', 'zh', 'vi', 'fr', 'de', 'es', 'ru'])
    a = ap.parse_args()
    if a.source in ('seoul', 'seoulsheet'):
        {'seoul': seoul, 'seoulsheet': seoulsheet}[a.source](a.dataset)
    elif a.source == 'wiki':
        wiki(a.lang)
    elif a.source == 'datagokrsearch':
        datagokrsearch(a.part)
    elif a.source == 'datagokr' and a.part != '0/1':
        datagokr(a.part)
    else:
        {'khs': khs, 'kowiki': kowiki, 'datagokr': datagokr, 'seoulsearch': seoulsearch, 'probe': probe, 'osm': osm, 'commons': commons, 'wikidata': wikidata}[a.source]()
    if a.show and os.path.isdir(OUT):
        for n in sorted(os.listdir(OUT)):
            if n.endswith(('.ndjson', '.b64')):
                print('\n'.join('@@' + n.rsplit('.', 1)[0] + ' ' + x for x in open(f'{OUT}/{n}', encoding='utf-8').read().splitlines()))
            elif n.endswith('.bin'):
                raw = open(f'{OUT}/{n}', 'rb').read()
                try:
                    t = raw.decode('utf-8-sig')
                except UnicodeDecodeError:
                    t = raw.decode('cp949', 'replace')
                if '\0' not in t:
                    print('\n'.join('@@' + n[:-4] + ' ' + x for x in t.splitlines()))
