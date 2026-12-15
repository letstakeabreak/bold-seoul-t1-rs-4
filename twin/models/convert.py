"""Rebuild the B601-DM three.js buffers from the bundled Seeed visual source."""
import json
from pathlib import Path
import struct
import xml.etree.ElementTree as ET
from zipfile import ZipFile

folder = Path(__file__).resolve().parent
root = 'Rebot_Arm_description/DM/'
buffer = bytearray()
parts = []
joints = []


def numbers(element, attribute):
    return list(map(float, element.get(attribute).split()))


def add_stl(data):
    # Reuse exact float32 coordinates. Preserve the winding of every STL face.
    count, = struct.unpack_from('<I', data, 80)
    assert len(data) == 84 + count * 50
    vertices = {}
    indices = bytearray()
    for face in range(count):
        start = 84 + face * 50 + 12
        for i in (start, start + 12, start + 24):
            vertex = data[i:i + 12]
            indices.extend(struct.pack('<I', vertices.setdefault(vertex, len(vertices))))
    offset = len(buffer)
    buffer.extend(b''.join(vertices))
    buffer.extend(indices)
    return dict(offset=offset, vertices=len(vertices), indices=count * 3)


with ZipFile(folder / 'DM-source.zip') as source:
    robot = ET.fromstring(source.read(root + 'urdf/ReBot_Arm_DM.urdf'))
    colors = {m.get('name'): numbers(m.find('color'), 'rgba')[:3] for m in robot.findall('material')}
    for link in robot.findall('link'):
        for visual in link.findall('visual'):
            assert visual.find('origin').attrib == {'xyz': '0 0 0', 'rpy': '0 0 0'}
            mesh = visual.find('geometry/mesh')
            assert 'scale' not in mesh.attrib
            path = root + mesh.get('filename')[3:]
            parts.append(dict(link=link.get('name'), name=visual.get('name'),
                              color=colors[visual.find('material').get('name')],
                              **add_stl(source.read(path))))
    for joint in robot.findall('joint'):
        origin = joint.find('origin')
        entry = dict(name=joint.get('name'), type=joint.get('type'),
                     parent=joint.find('parent').get('link'), child=joint.find('child').get('link'),
                     xyz=numbers(origin, 'xyz'), rpy=numbers(origin, 'rpy'),
                     axis=numbers(joint.find('axis'), 'xyz'))
        limit = joint.find('limit')
        if limit is not None:
            entry['range'] = [float(limit.get(k)) for k in ('lower', 'upper')]
        joints.append(entry)

assert len(parts) == 34 and len(joints) == 9
meta = dict(notice='Seeed Studio Co., Ltd. © 2026. Converted 2026-12-15 to indexed buffers. '
                   'CERN-OHL-W-2.0. See ATTRIBUTION.md and DM-source.zip.',
            bytes=len(buffer), joints=joints, parts=parts)
(folder / 'dm.json').write_text(json.dumps(meta, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
(folder / 'dm.bin').write_bytes(buffer)
print(len(parts), 'parts,', sum(p['indices'] for p in parts) // 3, 'triangles,', len(buffer), 'bytes')
