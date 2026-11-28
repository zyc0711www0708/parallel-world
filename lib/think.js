/**
 * 思考模块包：生成前"先自查一遍"的检查清单。
 * 这里只做数据操作，渲染交给 ui.js。
 */

import { DEFAULT_THINK_MODULES } from './config.js';

function clone(list) {
    return JSON.parse(JSON.stringify(list));
}

export function ensureModules(cfg) {
    if (!Array.isArray(cfg.think.modules) || !cfg.think.modules.length) {
        cfg.think.modules = clone(DEFAULT_THINK_MODULES);
    }
    return cfg.think.modules;
}

export function enabledModules(cfg) {
    if (!cfg.think.enabled) return [];
    return ensureModules(cfg).filter(m => m.enabled && String(m.content || '').trim());
}

export function toggleModule(cfg, id, on) {
    const mod = ensureModules(cfg).find(m => m.id === id);
    if (!mod) return false;
    mod.enabled = on == null ? !mod.enabled : !!on;
    return true;
}

export function setModuleContent(cfg, id, patch) {
    const mod = ensureModules(cfg).find(m => m.id === id);
    if (!mod) return false;
    if (patch.name != null) mod.name = String(patch.name);
    if (patch.content != null) mod.content = String(patch.content);
    return true;
}

export function addModule(cfg, { name = '新模块', content = '' } = {}) {
    const list = ensureModules(cfg);
    const id = `custom_${Date.now().toString(36)}`;
    list.push({ id, name: String(name), enabled: true, content: String(content) });
    return id;
}

export function removeModule(cfg, id) {
    const list = ensureModules(cfg);
    const idx = list.findIndex(m => m.id === id);
    if (idx < 0) return false;
    list.splice(idx, 1);
    if (!list.length) cfg.think.modules = clone(DEFAULT_THINK_MODULES);
    return true;
}

export function moveModule(cfg, id, delta) {
    const list = ensureModules(cfg);
    const idx = list.findIndex(m => m.id === id);
    if (idx < 0) return false;
    const target = idx + delta;
    if (target < 0 || target >= list.length) return false;
    const [item] = list.splice(idx, 1);
    list.splice(target, 0, item);
    return true;
}

export function resetModules(cfg) {
    cfg.think.modules = clone(DEFAULT_THINK_MODULES);
    return cfg.think.modules;
}

export function activeCount(cfg) {
    return enabledModules(cfg).length;
}
