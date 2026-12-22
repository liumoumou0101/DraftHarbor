const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { writeFileAtomic } = require('../desktop/storage/atomic-write');

(async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'draftharbor-durable-write-'));
    const writeFile = fs.writeFile;
    try {
        const target = path.join(root, 'scene.md');
        await writeFile(target, '旧稿。');
        fs.writeFile = async (file, content, options) => {
            assert.equal(options?.flush, true, 'flush content before publishing a durable manuscript version');
            throw Object.assign(new Error('flush failed'), { code: 'EIO' });
        };
        await assert.rejects(writeFileAtomic(target, '新稿。'), /flush failed/);
        assert.equal(await fs.readFile(target, 'utf8'), '旧稿。');
        assert.deepEqual(await fs.readdir(root), ['scene.md']);
        fs.writeFile = writeFile;
        await writeFileAtomic(target, '持久正文。\r\n🙂');
        assert.equal(await fs.readFile(target, 'utf8'), '持久正文。\r\n🙂');
        console.log('Atomic writes flush before publication and preserve the old file if flushing fails.');
    } finally {
        fs.writeFile = writeFile;
        assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
        assert.ok(path.basename(root).startsWith('draftharbor-durable-write-'));
        await fs.rm(root, { recursive: true, force: true });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
