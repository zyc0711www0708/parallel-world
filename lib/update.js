/**
 * 扩展自己的「检查 / 执行更新」。
 *
 * 走的是酒馆自带的两个端点，不直连 GitHub：
 *   POST /api/extensions/version  { extensionName, global }
 *        → { currentBranchName, currentCommitHash, isUpToDate, remoteUrl }
 *   POST /api/extensions/update   { extensionName, global }
 *        → { shortCommitHash, extensionPath, isUpToDate, remoteUrl }
 *
 * 为什么用它们而不是自己去 fetch raw.githubusercontent：
 *   1. 这两个端点是酒馆在服务器侧执行 git fetch / git pull，不受浏览器跨域和
 *      本地网络能不能连 GitHub 的影响；
 *   2. 失败原因（权限不足、不是 git 仓库、拉取失败）酒馆会回具体文字，我们能照实显示。
 *
 * 已知边界：
 *   - 文件夹不是 git 仓库（当初手动拷进去的）时，酒馆的 /version 会回
 *     `{ isUpToDate: true, remoteUrl: '' }` —— 注意这里的 true 不代表真的最新，
 *     而是"没法判断"。所以 remoteUrl 为空时我们单独报「这份是手动装的」，
 *     绝不能显示「已是最新」，那是骗人。
 *   - 更新完必须刷新页面才生效，这一点照实提示。
 */

/** 本扩展在酒馆里的文件夹名。从模块自身的 URL 反推，改名也不用改代码。 */
export function folderName() {
    try {
        // 注意：本文件在 lib/ 里，所以要往上退一层才是扩展根目录。
        // 直接取 '.' 会得到 "lib"，那是个永远不存在的扩展名。
        const url = new URL('../', import.meta.url);
        const parts = url.pathname.split('/').filter(Boolean);
        const last = parts[parts.length - 1] || '';
        return decodeURIComponent(last) || 'parallel-world';
    } catch {
        return 'parallel-world';
    }
}

/** 读本地 manifest.json 里的版本号。读不到就回空串（不阻塞界面）。 */
export async function localVersion() {
    try {
        const url = new URL('../manifest.json', import.meta.url);
        const res = await fetch(url.href, { cache: 'no-store' });
        if (!res.ok) return '';
        const json = await res.json();
        return String(json?.version || '');
    } catch {
        return '';
    }
}

function headers(ctx) {
    const h = { 'Content-Type': 'application/json' };
    try {
        const extra = ctx?.getRequestHeaders?.();
        // 酒馆开了 CSRF 时必须带上，否则这些写操作会被拒
        if (extra && typeof extra === 'object') Object.assign(h, extra);
    } catch {
        // 拿不到就按最小集合发，让服务端自己拒
    }
    return h;
}

async function postJson(ctx, path, body) {
    const res = await fetch(path, {
        method: 'POST',
        headers: headers(ctx),
        body: JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) {
        // 酒馆这些端点出错时 body 是纯文本（例如「You don't have permission...」）
        throw new Error(text || `${res.status} ${res.statusText}`);
    }
    try {
        return JSON.parse(text);
    } catch {
        throw new Error(`服务器返回的不是 JSON：${String(text).slice(0, 120)}`);
    }
}

/**
 * 问一次「有没有新版」。
 * @param {object} ctx 酒馆上下文（要能用 getRequestHeaders）
 * @returns {Promise<{state:'latest'|'behind'|'norepo'|'error', local:string,
 *   commit?:string, branch?:string, remoteUrl?:string, message?:string}>}
 *   state 的四种含义：
 *     latest  —— 确认是最新的
 *     behind  —— 有新版本（点更新能拉到）
 *     norepo  —— 这个文件夹不是 git 仓库，没法一键更新（多半是手动拷进去的）
 *     error   —— 问不到（没权限 / 服务器报错 / 连不上）
 */
export async function checkUpdate(ctx) {
    const local = await localVersion();
    const name = folderName();
    // global 先按 false 问（单用户安装是常态），问不到再按 true 问一次。
    // 两个都问不到就报错，不猜。
    const tried = [];
    for (const global of [false, true]) {
        try {
            const data = await postJson(ctx, '/api/extensions/version', { extensionName: name, global });
            const remoteUrl = String(data?.remoteUrl || '');
            if (!remoteUrl) {
                // 端点能通，但说这不是 git 仓库 —— 不用再按 global:true 试了
                return { state: 'norepo', local, branch: '', commit: '' };
            }
            return {
                state: data?.isUpToDate === false ? 'behind' : 'latest',
                local,
                branch: String(data?.currentBranchName || ''),
                commit: String(data?.currentCommitHash || '').slice(0, 7),
                remoteUrl,
            };
        } catch (err) {
            tried.push(String(err?.message || err));
        }
    }
    return { state: 'error', local, message: tried[tried.length - 1] || '问了两次都没成功' };
}

/**
 * 真的去更新（git pull）。成功后必须刷新页面才生效。
 * @returns {Promise<{ok:boolean, commit?:string, already?:boolean, message?:string}>}
 */
export async function runUpdate(ctx) {
    const name = folderName();
    const tried = [];
    for (const global of [false, true]) {
        try {
            const data = await postJson(ctx, '/api/extensions/update', { extensionName: name, global });
            return {
                ok: true,
                commit: String(data?.shortCommitHash || '').slice(0, 7),
                already: data?.isUpToDate === true,
            };
        } catch (err) {
            tried.push(String(err?.message || err));
        }
    }
    return { ok: false, message: tried[tried.length - 1] || '更新失败，原因不明' };
}
