const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { createHttpTestServer } = require('../desktop/protocol/http-test-server');

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => setImmediate(resolve));

async function fixture() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'draftharbor-http-drain-'));
    const gates = new Map();
    for (const kind of ['app', 'updater', 'ended']) gates.set(kind, { entered: deferred(), release: deferred(), done: deferred(), connectionClosed: deferred() });
    async function handle(kind, response) {
        const gate = gates.get(kind);
        response.on('close', gate.connectionClosed.resolve);
        if (kind === 'ended') response.end('response completed before background file access');
        gate.entered.resolve();
        try {
            await gate.release.promise;
            await fs.mkdir(path.join(root, 'book-2'), { recursive: true });
            await fs.writeFile(path.join(root, 'book-2', kind + '.txt'), 'handler finished');
            if (!response.destroyed && !response.writableEnded) response.end('done');
        } finally { gate.done.resolve(); }
        return true;
    }
    const { startDesktopServers } = createHttpTestServer({
        projectSaveRoot: async () => path.join(root, 'projects'), backupRoot: async () => path.join(root, 'backups'),
        jsonResponse: (response, status, value) => { response.writeHead(status); response.end(JSON.stringify(value)); },
        handleAppApi: async (_req, res, _app, _data, url) => handle(url.pathname === '/ended' ? 'ended' : 'app', res),
        handleUpdaterApi: async (_req, res) => handle('updater', res), serveStatic: async () => {}
    });
    const servers = await startDesktopServers({ appRoot: root, dataRoot: root });
    const clients = [];
    function request(url) { const client = http.get(url); client.on('error', () => {}); clients.push(client); return client; }
    return { root, gates, servers, request, async cleanup() {
        for (const client of clients) client.destroy();
        for (const gate of gates.values()) gate.release.resolve();
        await Promise.all(Array.from(gates.values()).filter(g => g.used).map(g => g.done.promise));
        await servers.close();
        const target = path.resolve(root);
        assert.equal(path.dirname(target), path.resolve(os.tmpdir()));
        assert.ok(path.basename(target).startsWith('draftharbor-http-drain-'));
        await fs.rm(target, { recursive: true, force: true });
    } };
}

(async () => {
    let f = await fixture();
    try {
        const appGate = f.gates.get('app'), updaterGate = f.gates.get('updater'); appGate.used = true; updaterGate.used = true;
        const app = f.request(f.servers.appUrl + '/slow'), updater = f.request(f.servers.updaterUrl + '/slow');
        await Promise.all([appGate.entered.promise, updaterGate.entered.promise]);
        app.destroy(); updater.destroy();
        await Promise.all([appGate.connectionClosed.promise, updaterGate.connectionClosed.promise]);
        const socketsClosed = Promise.all([once(f.servers.appServer, 'close'), once(f.servers.updaterServer, 'close')]);
        let resolved = false;
        const closing = Promise.resolve(f.servers.close()).then(() => { resolved = true; });
        await socketsClosed; await tick();
        assert.equal(resolved, false, 'close must wait for aborted app/updater handlers after their sockets have closed');
        appGate.release.resolve(); await appGate.done.promise; await tick();
        assert.equal(resolved, false, 'both servers must drain, not just the app server');
        updaterGate.release.resolve(); await closing;
        assert.equal(await fs.readFile(path.join(f.root, 'book-2', 'updater.txt'), 'utf8'), 'handler finished');
        await f.servers.close();
        console.log('PASS aborted clients cannot let close finish before both delayed file handlers');
    } finally { await f.cleanup(); }

    f = await fixture();
    try {
        const gate = f.gates.get('ended'); gate.used = true;
        const response = await new Promise((resolve, reject) => { const client = f.request(f.servers.appUrl + '/ended'); client.once('response', resolve); client.once('error', reject); });
        response.resume(); await once(response, 'end'); await gate.entered.promise;
        let resolved = false;
        const closing = Promise.resolve(f.servers.close()).then(() => { resolved = true; });
        await tick();
        assert.equal(resolved, false, 'response completion must not erase a still-running async handler');
        gate.release.resolve(); await closing;
        assert.equal(await fs.readFile(path.join(f.root, 'book-2', 'ended.txt'), 'utf8'), 'handler finished');
        console.log('PASS completed responses still drain their remaining async file work');
    } finally { await f.cleanup(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
