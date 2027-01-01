"""Exercise the Blender export paths with fake scenes under a fresh temporary root."""
import hashlib
import json
from pathlib import Path
import runpy
import struct
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch


class LandmarkBuild(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.script = self.root / 'scripts/build-landmarks.py'
        self.output = self.root / 'public/models/sites'
        self.catalog = self.root / 'src/maps/siteModelCatalog.json'
        data = self.root / 'assets/landmarks/sites.json'
        for path in [self.output, self.script.parent, self.catalog.parent, data.parent]:
            path.mkdir(parents=True)
        self.script.write_bytes((Path(__file__).resolve().parents[1] / 'scripts/build-landmarks.py').read_bytes())
        data.write_text('{"sites":[]}', encoding='utf8')
        self.bpy = MagicMock()

    def build(self):
        with patch.dict(sys.modules, {'bpy': self.bpy, 'mathutils': MagicMock()}):
            return runpy.run_path(str(self.script))

    def test_cleanup_checks_previous_catalog_and_content(self):
        entries = {'slug': 'old'}
        for lod in ['near', 'far']:
            raw = lod.encode()
            name = 'old-' + lod + '-' + hashlib.sha256(raw).hexdigest()[:12] + '.glb'
            entries[lod] = {'url': '/models/sites/' + name, 'bytes': len(raw)}
            (self.output / name).write_bytes(raw)
        self.catalog.write_text(json.dumps([entries]), encoding='utf8')
        edited = self.output / Path(entries['far']['url']).name
        edited.write_bytes(b'new')
        hand = self.output / 'art-by-hand.glb'
        hand.write_bytes(b'original')
        self.build()
        self.assertFalse((self.output / Path(entries['near']['url']).name).exists())
        self.assertTrue(hand.exists(), 'removed a hand-made model')
        self.assertEqual(edited.read_bytes(), b'new')

    def test_missing_catalog_keeps_unknown_models(self):
        other = self.output / 'other-far-0123456789ab.glb'
        other.write_bytes(b'original')
        self.build()
        self.assertEqual(other.read_bytes(), b'original')

    def test_export_does_not_overwrite_existing_files(self):
        export = self.build()['export_model']
        source = self.output / 'test-near.glb'
        source.write_bytes(b'original')
        chunk = b'{"meshes":[{"primitives":[{"indices":0}]}],"accessors":[{"count":3}]}'
        raw = bytes(12) + struct.pack('<I', len(chunk)) + b'JSON' + chunk
        self.bpy.ops.export_scene.gltf.side_effect = lambda filepath, **_: Path(filepath).write_bytes(raw)
        model = export(MagicMock(), 'test', 'near')
        self.assertEqual(export(MagicMock(), 'test', 'near'), model)
        with self.subTest('temporary name'):
            self.assertEqual(source.read_bytes(), b'original')
        final = self.output / Path(model['url']).name
        final.write_bytes(b'edited')
        with self.assertRaises(FileExistsError):
            export(MagicMock(), 'test', 'near')
        self.assertEqual(final.read_bytes(), b'edited')


if __name__ == '__main__':
    unittest.main()
