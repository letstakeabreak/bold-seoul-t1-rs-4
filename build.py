"""Build the offline field kit without reading user data or official form drafts."""
import json, re
from pathlib import Path
ROOT=Path(__file__).resolve().parent
SRC=ROOT/'src'
KIT=ROOT/'kit'
def read(p):
    return p.read_text(encoding='utf-8')
def build(private):
    js='\n'.join(read(SRC/(key+'.js')) for key in ('checks','judge','rs','dm','app'))
    data={'official':read(KIT/'judge'/'공식안내.txt').strip(),'rubric':json.loads(read(KIT/'judge'/'rubric.json')),'glove':read(KIT/'출발점비교.html'),'handoff':read(KIT/'입력전환.html'),'kick':read(KIT/'첫장면.html'),'tile':read(KIT/'마지막한칸.html'),'poster':read(KIT/'포스터.html'), 'scene':read(KIT/'장면비교.html'),'brief':read(KIT/'합류_첫20분.txt'),'variant':'local' if private else 'share'}
    content=json.dumps(data,ensure_ascii=False,separators=(',',':')).replace('<',r'\u003c').replace('>',r'\u003e').replace('&',r'\u0026')
    glyphs=''
    for j,caption in [(-1,'처음 5'),(9,'결과 6'),(5,'결과 9')]:
        cells=''.join('<i class="'+('black' if u=='1' else 'added' if k==j else '')+'"></i>' for k,u in enumerate('111100111001111'))
        glyphs+='<div><div class="glyph">'+cells+'</div>'+caption+'</div>'
    intro=read(SRC/'first.html').replace('@@DIGITS@@',glyphs)
    has_history=private and (ROOT/'research'/'개인복기.html').is_file()
    args={'PRIVATE':'<p class="privateLinks"><a href="#past">VR 제출 초안과 모의 검토</a> &nbsp; <a href="#history">회고 101건 검색</a></p>' if has_history else '', 'INTRO':intro,'RESEARCH':read(ROOT/'research'/'개인복기.html') if has_history else '','CSS' :read(SRC/'web.css'),'SCRIPT':js,'TEAM':'<strong class="nowrap">t1-RS-4</strong>에 4명이 배정됐습니다.' if private else '자리를 찾기 어려우면 운영 데스크에 배정 코드를 보여 주세요.','FRAG':'#t1-RS-4' if private else '', 'PAYLOAD':content}
    html=re.sub('@@([A-Z]+)@@',lambda m:args[m[1]],read(SRC/'page.html'))
    assert '@@' not in html and '</script' not in js.lower()
    target=ROOT.parent/'reports'/'2026-12-15_BOLD_SEOUL_T1.html' if private else KIT/'현장도구.html'
    if not private:assert 't1-RS-4' not in html
    target.parent.mkdir(parents=True,exist_ok=True)
    target.write_text(html,encoding='utf-8')
    print(target, target.stat().st_size)
if __name__=='__main__':
    build(False);build(True)

