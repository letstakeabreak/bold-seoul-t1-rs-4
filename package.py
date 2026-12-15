"""Package only reviewed resources. The private report and team credentials stay out."""
from pathlib import Path
from datetime import datetime
import os, tempfile, unicodedata, re, subprocess, zipfile, json, hashlib
root=Path(__file__).resolve().parent
kit=root/'kit'
out=root.parent/'reports'/'2026-12-15_BOLD_SEOUL_T1_팀용.zip'
allowed=('먼저_읽기.txt','현장도구.html','현장_심사카드.txt','합류_첫20분.txt','제출폼_빈칸.txt','포스터.html','장면비교.html','첫장면.html','마지막한칸.html','입력전환.html','출발점비교.html',
         'judge/모의심사.command','judge/judge.py','judge/rubric.json','judge/공식안내.txt','judge/사용법.md',
         'video/시연영상.command','video/demo.py','video/현장안내.md')
stop=re.compile(r"dl_(?:live|test)_[\w-]{7,}|t1[-_ ]rs[-_ ]4|고기범|kogibeom|/Users/miro|/home/\w+/|https?://[^ ]+[?&](?:tk|pk|access_token|token|auth)=|(?:gh[pousr]_|sk-proj-|github_pat_)[\w-]{10,}|[\w.-]+@[\w.-]+\.[a-z]{2,}",re.I)
def pack():
 (root/'qa').mkdir(exist_ok=True)
 out.parent.mkdir(parents=True,exist_ok=True)
 work=Path(tempfile.mkdtemp(prefix='bundle-',dir=root/'qa'))
 path=work/'team.zip'
 with zipfile.ZipFile(path,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=8) as z:
  for name in allowed:
   p=kit/name
   assert p.is_file() and not p.is_symlink() and p.resolve().is_relative_to(kit)
   raw=p.read_text(encoding='utf-8')
   assert not stop.search(raw),name
   assert not any(w in raw for w in ('검수 전용','가상 시험용 포스터','test@example','T1-demo_101','mail.google.com','</자료> $(touch'))
   z.write(p,'T1/'+unicodedata.normalize('NFC',name))
 with zipfile.ZipFile(path) as z:
  assert not z.testzip() and len(z.namelist())==len(allowed)
  for name in allowed:
   ent=z.getinfo('T1/'+name)
   if name.endswith('.command'):assert (ent.external_attr>>16)&0o111
   assert z.read(ent)==(kit/name).read_bytes()
 subprocess.run(['/usr/bin/ditto','-x','-k',str(path),str(work)],check=True)
 for name in allowed:
  p=work/'T1'/name
  assert p.read_bytes()==(kit/name).read_bytes(),name
  if name.endswith('.command'):assert os.access(p,os.X_OK)
 path.replace(out)
 proof=dict(time=datetime.now().isoformat(),files=len(allowed),archive=str(out),unpacked=str(work/'T1'),byte_size=out.stat().st_size,sha256=hashlib.sha256(out.read_bytes()).hexdigest(),tests=['CRC','access','sensitive text','source equality','ditto'])
 (root/'qa'/'bundle.json').write_text(json.dumps(proof,ensure_ascii=False,indent=2))
 print(proof)
if __name__=='__main__':pack()

