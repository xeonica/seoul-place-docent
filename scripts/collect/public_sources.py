#!/usr/bin/env python3
"""서울 도슨트 공개자료 수집기 (표준 라이브러리만 사용)

쓰는 법
  python3 collect.py khs       # 국가유산청: 서울 국가유산 목록 (키 없음)
  python3 collect.py wikidata  # 위키데이터: 서울의 좌표 있는 장소 (키 없음, CC0)
  python3 collect.py seoul --dataset 서비스이름   # 열린데이터광장 (환경변수 SEOUL_OPENDATA_KEY)
결과는 out/<출처>.ndjson 에 이어 쓰고, 다시 실행하면 이미 받은 쪽은 건너뜁니다.
robots.txt가 막으면 받지 않습니다. 이미지와 본문은 받지 않고 목록 정보만 받습니다.
키는 환경변수로만 읽고, 파일이나 화면에 적지 않습니다.
"""
import argparse, datetime, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request, urllib.robotparser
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


def get(url, hide=None, accept='*/*'):
    show = url.replace(hide, '***') if hide else url
    if not allowed(url):
        sys.exit(f'robots.txt가 막아 받지 않습니다: {show}')
    for n in range(4):
        time.sleep(WAIT * (2 ** n))
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': accept})
            return urllib.request.urlopen(req, timeout=60).read().decode('utf-8', 'replace')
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


def parse_wikidata(text):
    out = {}
    for b in json.loads(text)['results']['bindings']:
        v = lambda k: b.get(k, {}).get('value', '')
        m = re.match(r'Point\(([-\d.]+) ([-\d.]+)\)', v('c'))
        if not m or v('i') in out:
            continue
        out[v('i')] = row(title=v('iLabel'), summary=v('iDescription'), lon=float(m[1]), lat=float(m[2]), event_date_raw=v('d')[:10],
                          date_type='설립·건립일' if v('d') else '', source_institution='Wikidata', source_url=v('i').replace('http://', 'https://'),
                          reliability_tier='위키·OSM', rights_raw='CC0', rights_class='공개(PD·CC0)')
    return list(out.values())


def wikidata():
    # 서울을 0.05도 칸으로 나누어 받음
    done = done_pages('wikidata')
    for a in range(3742, 3772, 5):
        for o in range(12676, 12720, 5):
            tag = f'{a}-{o}'
            if tag in done:
                continue
            y, x = a / 100, o / 100
            q = f'''SELECT ?i ?iLabel ?iDescription ?c ?d WHERE {{
 SERVICE wikibase:box {{ ?i wdt:P625 ?c . bd:serviceParam wikibase:cornerSouthWest "Point({x} {y})"^^geo:wktLiteral ; wikibase:cornerNorthEast "Point({x + .05:.2f} {y + .05:.2f})"^^geo:wktLiteral . }}
 OPTIONAL {{ ?i wdt:P571 ?d }} SERVICE wikibase:label {{ bd:serviceParam wikibase:language "ko,en" }} }}'''
            url = 'https://query.wikidata.org/sparql?format=json&query=' + urllib.parse.quote(q)
            save('wikidata', tag, parse_wikidata(get(url, accept='application/sparql-results+json')))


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
    ap.add_argument('source', choices=['khs', 'wikidata', 'seoul'])
    ap.add_argument('--dataset')
    a = ap.parse_args()
    {'khs': khs, 'wikidata': wikidata}[a.source]() if a.source != 'seoul' else seoul(a.dataset)
