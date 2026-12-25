import converse from './converse/converse.min.js';
const status = document.getElementById('status');
const gateway = new URLSearchParams(location.search).get('gateway');
const client = window.converse || converse;
if (gateway) {
  client.plugins.add('frozen-gateway', {
    initialize() {
      const api = this._converse.api;
      api.listen.on('rosterInitialized', async () => {
        if (!/^[a-zA-Z0-9._+=-]{1,128}@[a-zA-Z0-9.-]{1,190}$/.test(gateway)) return;
        try { await api.chats.open(gateway); }
        catch { status.hidden=false; status.textContent = 'Open your gateway contact from the roster.'; }
      });
    }
  });
}
try {
  await client.initialize({
    assets_path:'./converse/', view_mode:'fullscreen', theme:'frosted', dark_theme:'frosted',
    i18n:'en', omemo_default:true, allow_registration:true, discover_connection_methods:true,
    show_connection_url_input:true, show_client_info:false, allow_url_history_change:false,
    allow_non_roster_messaging:true, persistent_store:'IndexedDB', play_sounds:false,
    auto_reconnect:true, loglevel:'warn', whitelisted_plugins:gateway ? ['frozen-gateway'] : []
  });
  status.hidden=true;
} catch {
  status.textContent = 'Unable to start XMPP. Check your Android System WebView version.';
}
