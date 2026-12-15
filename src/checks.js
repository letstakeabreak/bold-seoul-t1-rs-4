'use strict';
const deadline = Date.parse('2026-12-15T15:30:00+09:00');
const at = hhmm => Date.parse('2026-12-15T'+hhmm+':00+09:00');
const krStamp = t => new Date(t+32400000).toISOString().slice(0,19).replace('T',' ');
const clean = t => (typeof t==='string' ? t.trim() : '');
const enc = s => String(s??'').replace(/[&<>"']/g, x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const modes=['실물','모의','진단'], touches=['판단 보류','개입 없음','사람 개입'], outcomes=['성공','실패','중단','판단 보류'];
const fieldNames={
 io:'같은 시도의 입력과 응답',compare:'비교한 대상과 관찰한 차이',
 problem:'누가 겪는 어떤 문제입니까?',goal:'로봇팔이 맡을 일',criterion:'눈으로 확인할 성공 기준',bounds:'지켜야 할 조건',
 baseline:'처음에 막힌 부분',existing:'기존 자료와 사전 작업',today:'오늘 바꾼 부분',agent:'Codex가 맡은 일',human:'사람이 판단하거나 직접 한 일',
 model:'Dream-1을 실제로 사용한 범위',proof:'검증 방법과 관찰한 결과',limit:'남은 한계와 다음 확인',team:'팀 이름',title:'작품 이름',summary:'한 줄 소개'
};
const extraFields=['at_operation','at_physical','at_change','at_problem','compare','io'];
const draftFields=[...extraFields,...Object.keys(fieldNames).filter(k=>!extraFields.includes(k)),'body','youtube','links','condition','note','ref','duration','response','idea','constraints','changeNote'];
const limitMap={team:80,title:120,summary:200,body:3000,youtube:500,links:2000};
const secretPattern=/(?:dl_(?:live|test)_|sk-(?:proj-)?|gh[pousr]_|github_pat_|AIza|xox[baprs]-)[a-z0-9_-]{7,}/i;
const sensitive=/(?:dl_(?:live|test)_[\w-]{7,}|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|(?:\+82[-. ]?|0)10[-. ]?\d{3,4}[-. ]?\d{4}|(?:sk-|gh[pousr]_|github_pat_|AIza|xox[baprs]-)[A-Za-z\d_-]{10,}|(?:API[_ -]?KEY|비밀번호|password|secret|bearer|token|private[_ -]?key)\s*[:= ]\s*["']?[\w+./-]{5,}|https?:\/\/[^\s]*(?:[?&#](?:edit\w*|pk|tk|token|signature|access_token|secret|key|auth|password)=|\/(?:edit|manage|private)\/[\w-]{5,}|\/physical\/(?:me|submit)[#?]|[^\s/]+:[^\s/]+@)|(?:\/Users\/|[A-Z]:\\Users\\)[^/\s\\]+[/\\])/i;
const placeholder=/(?:\[[^\]\n]{0,80}\]|TODO|TBD|Lorem ipsum|임시 문구|내용 입력|가제입니다|예시 데이터|미작성|채워 주세요|작성 예정|○○|___)/i;
function urlType(line){
 if(!/^https?:\/\/[^\s\\]+$/i.test(line)||sensitive.test(line)) return '';
 try{
  const u=new URL(line), h=u.hostname.toLowerCase().replace(/\.$/,'');
  if(u.username||u.password||!h.includes('.')||h==='localhost'||/^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(h)||/\.(?:local|test|invalid|localhost|internal)$/.test(h)||/(^|\.)example\.(?:com|org|net)$/.test(h))return '';
  const parts=u.pathname.split('/').filter(Boolean);
  if(['youtu.be','youtube.com','www.youtube.com','m.youtube.com','music.youtube.com'].includes(h)){
   const id=h==='youtu.be'&&parts.length===1?parts[0]:u.pathname==='/watch'?u.searchParams.get('v'):parts.length===2&&['shorts','live','embed'].includes(parts[0])?parts[1]:'';
   return u.protocol==='https:'&&!u.port&&/^[A-Za-z0-9_-]{11}$/.test(id||'')?'youtube':'link';
  }
  return 'link';
 }catch{return ''}
}
function summarize(rows){
 const groups=new Map(), phys=rows.filter(r=>r.mode==='실물'), backed=phys.filter(r=>r.ref&&r.note);
 for(const r of rows){
  const k=JSON.stringify([r.mode,r.criterion,r.condition,r.touch]);
  if(!groups.has(k))groups.set(k,{mode:r.mode,criterion:r.criterion,condition:r.condition,touch:r.touch,total:0,ok:0,no:0,stop:0,unknown:0,refs:0,ids:[]});
  const g=groups.get(k);g.total++;g[['ok','no','stop','unknown'][outcomes.indexOf(r.result)]]++;
  if(r.ref)g.refs++;g.ids.push(r.id);
 }
 return {groups:Array.from(groups.values()),phys,backed,success:backed.filter(r=>r.result==='성공'),bad:phys.filter(r=>r.result==='실패'||r.result==='중단'),sim:rows.filter(r=>r.mode==='모의'),diag:rows.filter(r=>r.mode==='진단')};
}
function groupText(g){
 return [g.mode,g.condition||'조건 미기록',g.criterion||'기준 미기록',g.touch].join(' / ')+'  '+g.total+'회 중 성공 '+g.ok+'회, 실패 '+g.no+'회, 중단 '+g.stop+'회, 판단 보류 '+g.unknown+'회. 자료 위치 '+g.refs+'건.';
}
function rowText(r){
 return ['#'+r.id,r.time+' KST',r.mode,r.condition||'조건 미기록',r.criterion||'기준 미기록',r.touch,r.result,r.note,r.ref||'자료 위치 없음'].join(' | ');
}
function csv(rows){
 const guard=v=>{const t=String(v??'');return '"'+(/^[\s\u0000-\u001f]*[=+\-@＝＋－＠]/u.test(t)?"'":"")+t.replace(/"/g,'""')+'"'};
 return '\uFEFF'+[['번호','기록 시각 KST','종류','시험 조건','성공 기준','도중 개입','판정','관찰','자료 위치'],...rows.map(r=>[r.id,r.time,r.mode,r.condition,r.criterion,r.touch,r.result,r.note,r.ref])].map(row=>row.map(guard).join(',')).join('\r\n')+'\r\n';
}
function normalBody(f){
 const sections=[
  ['문제와 목표',['problem','goal']],
  ['처음 관찰한 현상',['baseline']],
  ['기존에 준비한 부분',['existing']],
  ['당일 작업과 각자의 역할',['today','agent','human','model']],
  ['검증 방법과 결과',['criterion','io','proof','compare']],
  ['현재 한계',['limit']]
 ];
 return sections.map(([label,fields])=>{const lines=fields.map(k=>clean(f[k])).filter(Boolean);return lines.length?label+'\n'+lines.join('\n'):''}).filter(Boolean).join('\n\n');
}
function entryBody(f){return clean(f.body)||normalBody(f)}
function validateForm(f,flags,poster){
 const errs=[],warn=[],body=entryBody(f), links=clean(f.links).split(/\r?\n/).map(clean).filter(Boolean), youtube=clean(f.youtube);
 const pub={team:clean(f.team),title:clean(f.title),summary:clean(f.summary),body,youtube,links:clean(f.links)};
 for(const [id,label] of Object.entries({team:'팀 이름',title:'작품 이름',summary:'한 줄 소개',body:'무엇을 만들었나요?',youtube:'YouTube 주소',links:'프로젝트 링크'})){
  const v=pub[id];
  if(['team','title','body'].includes(id)&&!v)errs.push(label+' 항목을 채워 주세요.');
  if(v.length>limitMap[id]) errs.push(label+' 분량이 '+limitMap[id]+'자를 넘었습니다.');
  if(sensitive.test(v)) errs.push(label+' 항목에 연락처나 비공개 정보로 보이는 내용이 있습니다.');
  if(placeholder.test(v)&&id!=='youtube'&&id!=='links')errs.push(label+' 항목에 임시 표시가 남아 있습니다.');
 }
 if(links.length>3)errs.push('프로젝트 링크는 최대 3개입니다.');
 if(links.some(x=>!urlType(x)))errs.push('공개 가능한 웹 주소만 한 줄에 하나씩 적어 주세요.');
 if(new Set(links).size!==links.length)warn.push('같은 링크가 반복됩니다.');
 if(!poster&&!youtube)errs.push('포스터 한 장 또는 YouTube 영상 주소가 필요합니다.');
 if(youtube){
  if(urlType(youtube)!=='youtube')errs.push('YouTube 동영상 공유 주소를 확인해 주세요.');
  const sec=Number(clean(f.duration));
  if(!/^\d{1,3}(\.\d{1,3})?$/.test(clean(f.duration))||sec<=0||sec>60)errs.push('영상 길이를 초 단위로 입력해 주세요. 1분을 넘길 수 없습니다.');
  if(!flags.video)errs.push('영상 공개 범위와 다른 기기에서 재생되는지 확인해 주세요.');
 }
 if(poster&&!flags.photo)errs.push('포스터의 실제 사진, 글자와 공개 범위를 확인해 주세요.');
 if(!flags.members)errs.push('공식 폼에서 전원 동의와 이름, 루마 이메일, 팀장 한 명을 확인해 주세요.');
 if(!flags.owner)errs.push('대표 제출자 한 명과 중복 제출 여부를 확인해 주세요.');
 if(!flags.approved)errs.push('팀과 공개 내용 및 근거를 대조해 주세요.');
 if(!/Codex|코덱스|에이전트/i.test(body))warn.push('본문에 에이전트가 맡은 일이 드러나는지 검토하세요.');
 if(!/기존|사전|미리|원래/.test(body)||!/오늘|당일|현장/.test(body))warn.push('사전 작업과 당일에 바꾼 부분을 나눠 주세요.');
 if(!/검증|시도|측정|관찰|확인|실험/.test(body))warn.push('실물에서 무엇으로 확인했는지 적어 주세요.');
 if(f.body&&normalBody(f)!==body)warn.push('직접 고친 본문을 사용합니다. 기록이 바뀌면 두 버전을 다시 대조하세요.');
 return {errs,warn,pub};
}
function formText(f,report){
 const p=report.pub;
 return ['T1 제출용 텍스트 초안','공식 제출이 아닙니다. 항목별로 검토한 뒤 옮겨 주세요.','', '01 팀과 프로젝트','팀 이름',p.team,'작품 이름',p.title,'참가 트랙','T1 Zero Shot Robots','한 줄 소개',p.summary,'무엇을 만들었나요?',p.body,'','02 함께 만든 사람들','이름, 루마 이메일, 팀장 한 명은 공식 폼에서 직접 확인합니다.','','03 결과물','포스터와 팀 사진은 공식 폼에서 직접 고릅니다.','YouTube 영상',p.youtube,'팀 사진은 선택입니다.','프로젝트 링크',p.links,'','https://ralphthon.org/physical/submit'].join('\n');
}
function safeWindow(now){
 if(now<at('10:30'))return ['체크인과 팀 합류','배정된 로봇팔 자리에서 오늘의 목표와 성공 기준을 먼저 듣습니다.','record','성공 기준 적기'];
 if(now<at('11:30'))return ['첫 시도를 남길 시간','11시 30분 전에 목표와 성공 기준을 적고, 실패 장면부터 보관합니다.','record','첫 시도 기록하기'];
 if(now<at('13:30'))return ['랍스터 룰 적용 중','13시 30분까지 노트북을 직접 조작하려면 먼저 가재탈을 씁니다.','home','점심 규칙 보기'];
 if(now<at('14:45'))return ['실물 결과를 확인할 시간','같은 조건에서 처음 막힌 장면과 수정 후 결과를 대조합니다.','record','시연 기록하기'];
 if(now<at('15:15'))return ['제출본을 모을 시간','포스터 또는 1분 이하 YouTube 영상과 설명을 대조합니다.','submit','제출 준비 열기'];
 if(now<deadline)return ['최종 제출 우선','대표 한 명이 공식 폼에서 최종 제출을 누르고 접수 화면을 보관합니다.','submit','제출 순서 보기'];
 if(now<at('17:00'))return ['정시 마감 경과','교대표에서 조와 시작 시각을 확인합니다. 접수에 문제가 있으면 운영진에게 알립니다.','practice','리허설 열기'];
 return ['행사 기록','정시 제출 기한이 지났습니다. 접수 여부는 공식 제출 내역에서 확인합니다.','submit','접수 확인 방법 보기'];
}
