import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { StorageMeter, inventory } from './src/services/sessions/storage-meter.ts';

function makeTree(root: string, depth: number, breadth: number, filesPerDir: number) {
  const dirs = [root];
  for (const d of dirs) {
    for (let f = 0; f < filesPerDir; f++) writeFileSync(join(d, ile+f+.txt), 'x'.repeat(200));
    const relDepth = d.split(/[/\\\\]/).length - root.split(/[/\\\\]/).length;
    if (relDepth < depth) {
      for (let b = 0; b < breadth; b++) {
        const nd = join(d, d+b);
        mkdirSync(nd, { recursive: true });
        dirs.push(nd);
      }
    }
  }
}
const home = mkdtempSync(join(tmpdir(), 'codeden-storage-after-'));
const wt = join(home, 'wt', 'proj');
mkdirSync(wt, { recursive: true });
for (let i = 0; i < 30; i++) { const ws = join(wt, 'ws'+i); mkdirSync(ws,{recursive:true}); makeTree(ws,4,5,6); }
const meter = new StorageMeter(home);
const inv = inventory(home);
const t0 = performance.now();
const res = inv.map(d => meter.peek(d));
const dt = performance.now()-t0;
console.log('dirs', inv.length, 'peek_ms', dt.toFixed(1), 'pending', res.filter(r=>r.pending).length);
