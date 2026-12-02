/**
 * 回合判定：什么时候才该「推进一次世界」。
 *
 * 背景（用户实测）：酒馆里触发渲染事件的地方太多了 —— 重进酒馆会把整段聊天重新渲染一遍、
 * 变量更新、别的插件改消息、切 swipe，全都会让 CHARACTER_MESSAGE_RENDERED 再响一次。
 * 以前只要这个事件一响就推进，于是「随便动一下世界就跟着动」。
 *
 * 这里给每条回复一个身份串：第几条消息 + 它的发送时间。
 * 这个串只在「真的多出一条新回复」时才会变 —— 重载、编辑、变量更新、切 swipe 都不变。
 */

/** 最后一条消息的身份串；不是「一条真正的角色回复」时返回空串。 */
export function replySignature(chat) {
    const list = Array.isArray(chat) ? chat : [];
    if (!list.length) return '';
    const m = list[list.length - 1];
    if (!m || typeof m !== 'object') return '';
    if (m.is_user === true) return '';
    if (m.is_system === true) return '';
    const extra = m.extra || {};
    if (extra.type === 'system' || extra.isSmallSys === true) return '';
    if (!String(m.mes ?? '').trim()) return '';
    return `${list.length}:${String(m.send_date ?? '')}`;
}

/**
 * 这次事件要不要推进。
 * @param {object} data 存档（里面 lastIds.lastAdvance 记着上次推进到哪条）
 * @param {Array} chat 当前聊天
 * @returns {{signature: string, advance: boolean, reason: string}}
 */
export function decideAdvance(data, chat) {
    const signature = replySignature(chat);
    if (!signature) return { signature, advance: false, reason: '最后一条不是角色正文' };
    const last = data?.lastIds?.lastAdvance;
    if (last === signature) return { signature, advance: false, reason: '这条回复已经推过' };
    return { signature, advance: true, reason: '新的一条回复' };
}

/** 记下「已经推到这条了」，供下次比对。必须写进存档才会跟着聊天走。 */
export function markAdvanced(data, signature) {
    if (!data || !signature) return data;
    if (!data.lastIds || typeof data.lastIds !== 'object') data.lastIds = {};
    data.lastIds.lastAdvance = signature;
    return data;
}