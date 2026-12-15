// MotorBridge 0.6.1 cli/scan.py, 12~17, 85~113, 266~301. 저장된 문자열만 읽습니다.
function analyzeScan(raw) {
 const lines=typeof raw==='string'?raw.trim().split(/\r\n?|\n/).map(x=>x.trim().replace(/[ \t]+/g,' ')).filter(Boolean):[];
 if(!lines.some(x=>/vendor=damiao\b|\[scan:damiao\]/.test(x)))return {...analyzeRS(raw),model:'B601-RS'};
 const model='B601-DM';
 const fail=(summary,detail='MotorBridge의 DM 직렬 조회 한 회분만 넣습니다. 장비는 이 도구와 연결되지 않습니다.')=>({ok:false,model,summary,detail});
 const wrong=()=>fail('DM 원문과 마지막 목록이 일치하지 않습니다.','대상 번호, 응답 내용, 합계와 순서를 대조합니다. 다른 시도의 응답으로 채우지 않습니다.');
 const invalid=()=>fail('지원하는 DM 직렬 조회 형식과 다릅니다.');
 const incomplete=n=>fail('DM 기록이 일부만 남았습니다.',n===undefined?'시작 정보, 응답 일곱 줄과 종료 목록이 모두 있어야 비교할 수 있습니다.':'마지막 목록에 '+n+'개가 있습니다. 시작 정보나 첫 응답이 빠져 전체 대조는 보류합니다.');
 if(lines.length>17||lines.filter(x=>x.startsWith('command=')).length>1||lines.filter(x=>x.startsWith('scan done:')).length>1)return fail('여러 기록 또는 다른 줄이 섞여 있습니다.');
 const j=lines.findIndex(x=>/^scan done: [0-7] motor\(s\) found$/.test(x));
 if(j===-1)return incomplete();
 const count=Number(lines[j].split(' ')[2]),tail=lines.slice(j+1);
 if(tail.length!==count)return wrong();
 const list=[];
 for(const line of tail){
  const m=/^probe=0x0([1-7]) vendor=damiao esc_id=(0x[\dA-F]{1,8}) mst_id=(0x[\dA-F]{1,8})$/.exec(line);
  if(!m||+m[1]!==+m[2]||(list.length&&+m[1]<=list.at(-1).n))return wrong();
  list.push({n:+m[1],m:+m[3]});
 }
 if(new Set(list.map(x=>x.m)).size!==list.length)return wrong();
 if(j<9&&lines.slice(0,j).every(x=>/^(?:command=scan vendor=damiao |\[scan:damiao\] |\[hit\] vendor=damiao |\[\.\. \] vendor=damiao )/.test(x)))return incomplete(count);
 if(j!==9)return invalid();
 const head=/^command=scan vendor=damiao transport=dm-serial (serial_port=\S+ serial_baud=[1-9]\d* model=[\w.-]+ id_range=\[0x1,0x7\] timeout_ms=\d+(?:\.\d+)?)$/.exec(lines[0]);
 if(!head||lines[1]!=='[scan:damiao] '+head[1])return invalid();
 const missed=[];let k=0;
 for(let n=1;n<=7;n++){
  const line=lines[n+1];
  if(line==='[.. ] vendor=damiao probe=0x0'+n+' no reply'){missed.push(n);continue}
  const row=list[k++];
  if(!row||row.n!==n||line!=='[hit] vendor=damiao probe=0x0'+n+' esc_id=0x'+n+' mst_id=0x'+row.m.toString(16).toUpperCase())return wrong();
 }
 if(k!==count)return wrong();
 if(missed.length)return fail('응답이 빠진 모터가 있습니다.','DM 원문에서 응답이 없는 번호는 '+missed.join(', ')+'입니다. 응답 수는 '+k+'개입니다. 원인은 판단하지 않습니다.');
 return {ok:true,model,summary:'DM 응답 7건이 마지막 목록과 일치합니다.',detail:'1번부터 7번까지 첫 응답과 마지막 목록을 대조했습니다. 실제 움직임, 조립 상태나 작업 성공은 별도 근거가 필요합니다.'};
}
