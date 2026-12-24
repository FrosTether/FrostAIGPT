// Frosted: private messenger on XMPP with OMEMO (Signal Protocol) encryption.
(function () {
  const converse = window.converse;
  const bridge = window.FrostedBridge;

  converse.plugins.add('frosted-bridge', {
    initialize() {
      const { api } = this._converse;
      const bare = (jid) => String(jid || '').split('/')[0];
      api.listen.on('connected', () => {
        if (bridge) bridge.setIdentity(bare(api.user.jid()));
      });
      api.listen.on('reconnected', () => {
        if (bridge) bridge.setIdentity(bare(api.user.jid()));
      });
      api.listen.on('disconnected', () => {
        if (bridge) bridge.setIdentity('');
      });
    }
  });

  converse.initialize({
    assets_path: './converse/',
    view_mode: 'fullscreen',
    theme: 'frosted',
    dark_theme: 'frosted',
    i18n: 'en',
    // Signal Protocol encryption (OMEMO) on by default in every chat that supports it.
    omemo_default: true,
    allow_registration: true,
    discover_connection_methods: true,
    show_connection_url_input: true,
    show_client_info: false,
    allow_url_history_change: false,
    allow_non_roster_messaging: true,
    auto_reconnect: true,
    persistent_store: 'IndexedDB',
    play_sounds: true,
    loglevel: 'warn',
    whitelisted_plugins: ['frosted-bridge']
  });
})();
