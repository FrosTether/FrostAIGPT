// Online delivery only. No body, carbon, archive replay or fallback to normal chat.
const NS = 'urn:finux:frozen:direct:1';
const jid = value => String(value || '').split('/')[0].toLowerCase();
const valid = s => /^[a-z0-9._+=-]{1,128}@[a-z0-9.-]{1,190}$/.test(s);
const packet = s => typeof s === 'string' && s.length >= 7600 && s.length <= 16000 &&
  s.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(s);
export function direct(api, bridge, message) {
  let socket, handler;
  const account = () => api.connection.connected() ? jid(api.user.jid()) : '';
  function connect() {
    const conn = api.connection.get();
    if (!conn || !bridge?.receiveDirect) return;
    if (socket === conn && handler) conn.deleteHandler(handler);
    socket = conn;
    handler = conn.addHandler(stanza => {
      try {
        if (socket !== conn || !account()) return true;
        const from = jid(stanza.getAttribute('from'));
        const to = jid(stanza.getAttribute('to'));
        const nodes = Array.from(stanza.children).filter(n => n.localName === 'sealed' && n.namespaceURI === NS);
        if (nodes.length === 1 && valid(from) && from !== to && to === account() &&
            packet(nodes[0].textContent)) bridge.receiveDirect(to, from, nodes[0].textContent);
      } catch { /* keep the listener alive */ }
      return true;
    }, NS, 'message', 'chat');
  }
  api.listen.on('connected', connect);
  api.listen.on('reconnected', connect);
  return {
    account,
    send(me, to, data) {
      if (!valid(me) || !valid(to) || me === to || account() !== me || !packet(data) ||
          !socket || socket !== api.connection.get() || !socket.authenticated) return false;
      try {
        const stanza = message({to, type:'chat', id:socket.getUniqueId('frozen')})
          .c('sealed', {xmlns:NS}).t(data).up()
          .c('no-store', {xmlns:'urn:xmpp:hints'}).up()
          .c('no-copy', {xmlns:'urn:xmpp:hints'}).tree();
        socket.send(stanza);
        return true;
      } catch { return false; }
    }
  };
}
