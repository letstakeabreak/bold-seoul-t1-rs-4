// MotorBridge cli/scan.py 118~184, 267~301. 이미 저장된 단일 실행의 두 출력 구간만 대조합니다.
function analyzeRS(text) {
  const fail = (summary, detail) => ({ok:false, summary, detail});
  const incomplete = () => fail('로그가 끝까지 이어지지 않습니다.', '시작 정보부터 종료 집계와 마지막 응답 목록까지 한 번의 기록이 모두 있어야 합니다.');
  const unknown = () => fail('지원하는 로그 형식과 다릅니다.', 'MotorBridge의 RobStride 스캔 원문 한 건만 넣으세요. 알 수 없는 줄은 응답으로 세지 않습니다.');
  const mismatch = () => fail('기록끼리 일치하지 않습니다.', '처음 기록한 응답과 마지막 목록의 모터 번호, 응답 내용과 집계 수를 대조하세요.');
  const range = () => fail('대상 번호 범위가 다릅니다.', 'RobStride 모터 ID 1부터 7까지의 기록만 판정합니다.');
  if (typeof text !== 'string' || !text.trim()) return fail('기록이 없습니다.', '이미 저장한 스캔 로그 한 건을 붙여 넣으세요.');
  const lines = text.split(/\r\n?|\n/).map(s => s.trim().replace(/[ \t]+/g,' ')).filter(Boolean);
  const count = re => lines.filter(s => re.test(s)).length;
  if (count(/^command=scan\b/) > 1 || count(/^\[scan:robstride\] (?:channel|serial_port)=/) > 1 || count(/^scan done:/) > 1) {
    return fail('여러 번의 기록이 섞여 있습니다.', '서로 다른 실행의 응답을 합산하지 않습니다. 한 번에 한 건만 붙여 넣으세요.');
  }
  if (lines.some(s=>/\b(?:traceback|error|failed|failure|exception|timeout|aborted|interrupted|fatal|keyboardinterrupt)\b|(?:Error|Exception):|오류|실패/i.test(s))) {
    return fail('오류 메시지가 있습니다.', '일부 응답이 있어도 오류가 섞인 로그로는 일치를 판정하지 않습니다.');
  }
  if (!/^command=scan\b/.test(lines[0])) {
    return lines.some(s=>/^\[scan:robstride\]|^\[hit\]|^scan done:|^probe=/.test(s)) ? incomplete() : unknown();
  }
  const cmd = /^command=scan vendor=robstride transport=([\w.-]+) (channel=\S+|serial_port=\S+ serial_baud=\d+) model=([\w.-]+) id_range=\[(0x[\da-fA-F]+),(0x[\da-fA-F]+)\] timeout_ms=(\d+(?:\.\d+)?)$/.exec(lines[0]);
  if (!cmd || ['dm-serial','dm-device'].includes(cmd[1])) return unknown();
  if ((cmd[1] === 'mcu-serial') !== cmd[2].startsWith('serial_port=')) return unknown();
  if (+cmd[4] !== 1 || +cmd[5] !== 7) return range();
  if (lines.length < 4) return incomplete();
  const scan = /^\[scan:robstride\] (channel=\S+|serial_port=\S+ serial_baud=\d+) model=([\w.-]+) id_range=\[(0x[\da-fA-F]+),(0x[\da-fA-F]+)\] timeout_ms=(\d+(?:\.\d+)?) feedback_ids=(0x[\da-fA-F]+(?:,0x[\da-fA-F]+)*) param_id=(0x[\da-fA-F]+)$/.exec(lines[1]);
  if (!scan || !/^rs[-_]?\d+$/i.test(scan[2])) return unknown();
  if (+scan[3] !== 1 || +scan[4] !== 7) return range();
  if (cmd[2] !== scan[1] || (cmd[3] === '4340' ? 'rs-00' : cmd[3]) !== scan[2] || cmd[6] !== scan[5]) {
    return fail('시작 정보가 일치하지 않습니다.', '장치와 모델, 시간 설정이 한 번의 기록 안에서 달라집니다.');
  }
  if (lines[2] !== '[scan:robstride] note: probe/device_id is the motor ID; feedback_id/host_id is the host-side ID') return unknown();
  const done = lines.findIndex(s => /^scan done:/.test(s));
  if (done < 0) return incomplete();
  const total = /^scan done: (0|[1-9]\d*) motor\(s\) found$/.exec(lines[done]);
  if (!total) return incomplete();
  const ids = [1,2,3,4,5,6,7];
  const hosts = new Set(scan[6].split(',').map(Number));
  const seen = new Map(), repeated = new Map(), absent = new Set();
  // probe가 모터 번호입니다. feedback_id와 responder_id는 응답 수에 포함하지 않습니다.
  for (let i = 3; i < lines.length; ++i) {
    if (i === done) continue;
    const first = i < done;
    const line = lines[i];
    const miss = /^\[\.\. \] vendor=robstride probe=(0x[\da-fA-F]{2}) no reply$/.exec(line);
    if (first && miss) {
      if (!ids.includes(+miss[1])) return range();
      if (absent.has(+miss[1]) || seen.has(+miss[1])) return mismatch();
      absent.add(+miss[1]);
      continue;
    }
    if (first !== line.startsWith('[hit] ')) return unknown();
    const row = first ? line.slice(6) : line;
    const hit = /^probe=(0x[\da-fA-F]{2}) vendor=robstride via=(ping|read-param) feedback_id=(0x[\da-fA-F]+) (.+)$/.exec(row);
    if (!hit) return !first && i === lines.length-1 && row.startsWith('probe=') ? incomplete() : unknown();
    const id = +hit[1], group = first ? seen : repeated;
    if (!ids.includes(id)) return range();
    if (group.has(id)) return fail('같은 모터 번호가 중복됩니다.', '각 응답 구간에서 같은 모터 ID가 두 번 이상 발견됐습니다. 마지막 반복 목록은 별도로 셉니다.');
    if (absent.has(id) || !hosts.has(+hit[3])) return mismatch();
    if (hit[2] === 'ping') {
      const ping = /^device_id=(0x[\da-fA-F]+|\d+) responder_id=(0x[\da-fA-F]+|\d+)$/.exec(hit[4]);
      if (!ping) return !first && i === lines.length-1 ? incomplete() : unknown();
      if (+ping[1] !== id) return fail('응답한 모터 번호가 다릅니다.', '조회한 번호와 장치가 답한 번호가 일치하지 않습니다.');
    } else {
      const param = /^param_id=(0x[\da-fA-F]+) value=([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)$/.exec(hit[4]);
      if (!param || !Number.isFinite(+param[2])) return !first && i === lines.length-1 ? incomplete() : unknown();
      if (+param[1] !== +scan[7]) return mismatch();
    }
    group.set(id,row);
  }
  if (repeated.size < +total[1]) return incomplete();
  if (seen.size !== +total[1] || repeated.size !== seen.size || [...seen].some(([id,row])=>repeated.get(id)!==row)) return mismatch();
  const missing = ids.filter(id => !seen.has(id));
  if (missing.length) return fail('응답이 빠진 모터가 있습니다.', '기록에 응답이 없는 모터 번호는 '+missing.join(', ')+'입니다. 장비 상태나 원인은 이 기록만으로 알 수 없습니다.');
  if ([...repeated.keys()].some((id,i)=>id!==ids[i])) return mismatch();
  return {ok:true,summary:'모터 ID 1부터 7까지의 응답 기록이 일치합니다.',detail:'첫 응답 7건이 마지막 목록과 같습니다. 이 기록은 실제 구동이나 영점 보정, 작업 성공을 증명하지 않습니다.'};
}
