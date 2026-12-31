#!/usr/bin/env python3
"""서울 도슨트 공개자료 수집기 (표준 라이브러리만 사용)

쓰는 법
  python3 collect.py khs       # 국가유산청: 서울 국가유산 목록 (키 없음)
  python3 collect.py kowiki    # 한국어 위키백과: 공식 덤프에서 서울 좌표가 있는 문서 제목 (키 없음)
  python3 collect.py datagokr  # 공공데이터포털: 로그인 없이 받는 서울 역사 파일 (키 없음)
  python3 collect.py seoul --dataset 서비스이름   # 열린데이터광장 (환경변수 SEOUL_OPENDATA_KEY)
결과는 out/<출처>.ndjson 에 이어 쓰고, 다시 실행하면 이미 받은 쪽은 건너뜁니다.
robots.txt가 막으면 받지 않습니다. 이미지와 본문은 받지 않고 목록 정보만 받습니다.
키는 환경변수로만 읽고, 파일이나 화면에 적지 않습니다.
"""
import argparse, datetime, gzip, html, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request, urllib.robotparser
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


def parse_kowiki(geo, page):
    gc, pc = columns(geo), columns(page)
    pos = {}
    for r in sql_rows(geo):
        d = dict(zip(gc, r))
        if d['gt_globe'] != 'earth' or d['gt_primary'] != '1' or 'NULL' in (d['gt_lat'], d['gt_lon']):
            continue
        y, x = float(d['gt_lat']), float(d['gt_lon'])
        if 37.41 <= y <= 37.72 and 126.75 <= x <= 127.20:
            pos[d['gt_page_id']] = (y, x, d.get('gt_type', ''))
    rows = []
    for r in sql_rows(page):
        d = dict(zip(pc, r))
        if d['page_id'] in pos and d['page_namespace'] == '0' and d['page_is_redirect'] == '0':
            y, x, kind = pos[d['page_id']]
            rows.append(row(title=d['page_title'].replace('_', ' '), lat=y, lon=x, note='' if kind == 'NULL' else kind,
                            institution_record_id=d['page_id'], source_institution='한국어 위키백과', reliability_tier='위키·OSM',
                            source_url='https://ko.wikipedia.org/wiki/' + urllib.parse.quote(d['page_title']),
                            rights_raw='CC BY-SA', rights_class='CC BY/BY-SA'))
    print(f'서울 좌표 {len(pos)}개, 문서 {len(rows)}건')
    return rows


def kowiki():
    base = 'https://dumps.wikimedia.org/kowiki/latest/kowiki-latest-'
    save('kowiki', 'all', parse_kowiki(get(base + 'geo_tags.sql.gz', raw=True), get(base + 'page.sql.gz', raw=True)))


DATAGOKR = '15052362 15052359 15122380 15134920 15122771 15094713 15021147 15052363 15120814'.split()


def datagokr():
    os.makedirs(OUT, exist_ok=True)
    for i in DATAGOKR:
        page_url = f'https://www.data.go.kr/data/{i}/fileData.do'
        try:
            text = html.unescape(get(page_url)).replace('\\/', '/')
        except SystemExit as e:
            print(i, e)
            continue
        name = (re.search(r'<title>\s*(.*?)\s*</title>', text, re.S) or ['', ''])[1]
        link = re.search(r'https://www\.data\.go\.kr/cmm/cmm/fileDownload\.do\?[\w=&%.-]+', text)
        terms = re.search(r'이용허락범위.{0,400}', re.sub(r'<[^>]+>|\s+', ' ', text))
        info = dict(id=i, title=name, page=page_url, terms=terms[0][:200] if terms else '', size=0)
        if not link:
            print(i, '파일 주소를 찾지 못함:', [text[max(0, m.start() - 80):m.end() + 120] for m in re.finditer(r'atchFileId|fileDownload|uddi:', text)][:6])
        else:
            body = get(link[0], raw=True)
            info['size'] = len(body)
            if len(body) < 30_000_000:
                open(f'{OUT}/{i}.bin', 'wb').write(body)
        with open(f'{OUT}/index.ndjson', 'a', encoding='utf-8') as f:
            f.write(json.dumps(info, ensure_ascii=False) + '\n')
        print(i, name[:60], info['size'], info['terms'][:80])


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


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('source', choices=['khs', 'kowiki', 'datagokr', 'seoul'])
    ap.add_argument('--dataset')
    ap.add_argument('--show', action='store_true', help='받은 목록을 실행 기록에도 적기')
    a = ap.parse_args()
    {'khs': khs, 'kowiki': kowiki, 'datagokr': datagokr}[a.source]() if a.source != 'seoul' else seoul(a.dataset)
    if a.show:
        for n in sorted(os.listdir(OUT)):
            if n.endswith('.ndjson'):
                print('\n'.join('@@' + n[:-7] + ' ' + x for x in open(f'{OUT}/{n}', encoding='utf-8').read().splitlines()))
            elif n.endswith('.bin'):
                raw = open(f'{OUT}/{n}', 'rb').read()
                try:
                    t = raw.decode('utf-8-sig')
                except UnicodeDecodeError:
                    t = raw.decode('cp949', 'replace')
                if '\0' not in t:
                    print('\n'.join('@@' + n[:-4] + ' ' + x for x in t.splitlines()))
