/**
 * Copyright (C) 2014 Open Whisper Systems
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 */
package org.smssecure.smssecure;

import android.content.Intent;
import android.database.ContentObserver;
import android.os.AsyncTask;
import android.os.Build;
import android.os.Bundle;
import android.provider.ContactsContract;
import android.support.annotation.NonNull;
import android.support.v7.app.ActionBar;
import android.support.v4.view.MenuItemCompat;
import android.support.v7.widget.SearchView;
import android.util.Log;
import android.view.Menu;
import android.view.MenuInflater;
import android.view.MenuItem;
import android.view.SubMenu;

import org.smssecure.smssecure.crypto.MasterSecret;
import org.smssecure.smssecure.database.DatabaseFactory;
import org.smssecure.smssecure.notifications.MessageNotifier;
import org.smssecure.smssecure.recipients.RecipientFactory;
import org.smssecure.smssecure.recipients.Recipients;
import org.smssecure.smssecure.service.KeyCachingService;
import org.smssecure.smssecure.util.dualsim.SubscriptionInfoCompat;
import org.smssecure.smssecure.util.dualsim.SubscriptionManagerCompat;
import org.smssecure.smssecure.util.DynamicLanguage;
import org.smssecure.smssecure.util.DynamicTheme;
import org.smssecure.smssecure.util.SilencePreferences;

import java.util.List;

public class ConversationListActivity extends PassphraseRequiredActionBarActivity
    implements ConversationListFragment.ConversationSelectedListener
{
  private static final String TAG = ConversationListActivity.class.getSimpleName();

  private final DynamicTheme    dynamicTheme    = new DynamicTheme   ();
  private final DynamicLanguage dynamicLanguage = new DynamicLanguage();

  private ConversationListFragment fragment;
  private ContentObserver observer;
  private MasterSecret masterSecret;
  private FrostHome home;
  private boolean smsRefused;
  private static final int PHONE_ROLE = 0x4610, PHONE_PERMS = 0x4611;
  private static final String[] PHONE_REQUIRED = {
      android.Manifest.permission.READ_PHONE_STATE,
      android.Manifest.permission.RECEIVE_SMS, android.Manifest.permission.RECEIVE_MMS,
      android.Manifest.permission.READ_SMS, android.Manifest.permission.SEND_SMS,
      android.Manifest.permission.READ_CONTACTS, android.Manifest.permission.WRITE_CONTACTS
  };

  private List<SubscriptionInfoCompat> activeSubscriptions;

  @Override
  protected void onPreCreate() {
    dynamicTheme.onCreate(this);
    dynamicLanguage.onCreate(this);
  }

  @Override
  protected void onCreate(Bundle icicle, @NonNull MasterSecret masterSecret) {
    this.masterSecret = masterSecret;
    this.activeSubscriptions = SubscriptionManagerCompat.from(this).getActiveSubscriptionInfoList();

    getSupportActionBar().setDisplayOptions(ActionBar.DISPLAY_SHOW_HOME | ActionBar.DISPLAY_SHOW_TITLE);
    getSupportActionBar().setTitle(R.string.app_name);
    // Preserve the selected online identity even when Phone is enabled later.
    android.content.SharedPreferences prefs = android.preference.PreferenceManager.getDefaultSharedPreferences(this);
    int sub = prefs.getInt(org.smssecure.smssecure.util.dualsim.DualSimUtil.ONLINE_IDENTITY_PREF, activeSubscriptions.isEmpty() ? -1 : activeSubscriptions.get(0).getSubscriptionId());
    if (!prefs.contains(org.smssecure.smssecure.util.dualsim.DualSimUtil.ONLINE_IDENTITY_PREF) && !org.smssecure.smssecure.crypto.IdentityKeyUtil.hasIdentityKey(this, sub)) {
      org.smssecure.smssecure.crypto.IdentityKeyUtil.generateIdentityKeys(this, masterSecret, sub, false);
    }
    prefs.edit().putInt(org.smssecure.smssecure.util.dualsim.DualSimUtil.ONLINE_IDENTITY_PREF, sub).apply();
    android.support.v4.app.Fragment restored = getSupportFragmentManager().findFragmentById(R.id.frozen_phone);
    if (restored != null) getSupportFragmentManager().beginTransaction().remove(restored).commitNow();
    home=new FrostHome(this,masterSecret,sub);
    org.smssecure.smssecure.database.FrostExpiry.resume(this);
  }

  @Override
  public void onResume() {
    super.onResume();
    dynamicTheme.onResume(this);
    dynamicLanguage.onResume(this);
    if (home != null) home.refreshPhone();
  }

  @Override
  public void onDestroy() {
    if (home != null) home.close();
    if (observer != null) getContentResolver().unregisterContentObserver(observer);
    super.onDestroy();
  }

  @Override
  public boolean onPrepareOptionsMenu(Menu menu) {
    MenuInflater inflater = this.getMenuInflater();
    menu.clear();
    if(home==null || !home.phoneVisible() || fragment==null || !phoneReady()) return false;

    inflater.inflate(R.menu.text_secure_normal, menu);

    menu.findItem(R.id.menu_clear_passphrase).setVisible(!SilencePreferences.isPasswordDisabled(this));

    inflateViewIdentities(menu);

    inflater.inflate(R.menu.conversation_list, menu);
    MenuItem menuItem = menu.findItem(R.id.menu_search);
    initializeSearch(menuItem);

    super.onPrepareOptionsMenu(menu);
    return true;
  }

  private void inflateViewIdentities(Menu menu) {
    if (Build.VERSION.SDK_INT >= 22 && activeSubscriptions.size() > 1) {
      menu.findItem(R.id.menu_my_identity).setVisible(false);
      MenuItem menuItem = menu.findItem(R.id.menu_my_identity_dual_sim);
      SubMenu identitiesMenu = menuItem.getSubMenu();
      for (SubscriptionInfoCompat subscriptionInfo : activeSubscriptions) {
        final int subscriptionId = subscriptionInfo.getSubscriptionId();
        identitiesMenu.add(Menu.NONE, Menu.NONE, Menu.NONE, subscriptionInfo.getDisplayName())
                      .setOnMenuItemClickListener(new MenuItem.OnMenuItemClickListener() {
                        @Override
                        public boolean onMenuItemClick(MenuItem item) {
                          handleMyIdentity(subscriptionId);
                          return true;
                        }
                      });
      }
    } else {
      menu.findItem(R.id.menu_my_identity_dual_sim).setVisible(false);
    }
  }

  private void initializeSearch(MenuItem searchViewItem) {
    SearchView searchView = (SearchView)MenuItemCompat.getActionView(searchViewItem);
    searchView.setQueryHint(getString(R.string.ConversationListActivity_search));
    searchView.setOnQueryTextListener(new SearchView.OnQueryTextListener() {
      @Override
      public boolean onQueryTextSubmit(String query) {
        if (fragment != null) {
          fragment.setQueryFilter(query);
          return true;
        }

        return false;
      }

      @Override
      public boolean onQueryTextChange(String newText) {
        return onQueryTextSubmit(newText);
      }
    });

    MenuItemCompat.setOnActionExpandListener(searchViewItem, new MenuItemCompat.OnActionExpandListener() {
      @Override
      public boolean onMenuItemActionExpand(MenuItem menuItem) {
        return true;
      }

      @Override
      public boolean onMenuItemActionCollapse(MenuItem menuItem) {
        if (fragment != null) {
          fragment.resetQueryFilter();
        }

        return true;
      }
    });
  }

  @Override
  public boolean onOptionsItemSelected(MenuItem item) {
    super.onOptionsItemSelected(item);

    switch (item.getItemId()) {
    case R.id.menu_archived_conversations: handleSwitchToArchive();        return true;
    case R.id.menu_new_group:              createGroup();                  return true;
    case R.id.menu_settings:               handleDisplaySettings();        return true;
    case R.id.menu_clear_passphrase:       handleClearPassphrase();        return true;
    case R.id.menu_mark_all_read:          handleMarkAllRead();            return true;
    case R.id.menu_import_export:          handleImportExport();           return true;
    case R.id.menu_my_identity:            handleMyIdentity();             return true;
    }

    return false;
  }

  @Override
  public void onCreateConversation(long threadId, Recipients recipients, int distributionType, long lastSeen) {
    Intent intent = new Intent(this, ConversationActivity.class);
    intent.putExtra(ConversationActivity.RECIPIENTS_EXTRA, recipients.getIds());
    intent.putExtra(ConversationActivity.THREAD_ID_EXTRA, threadId);
    intent.putExtra(ConversationActivity.DISTRIBUTION_TYPE_EXTRA, distributionType);
    intent.putExtra(ConversationActivity.TIMING_EXTRA, System.currentTimeMillis());
    intent.putExtra(ConversationActivity.LAST_SEEN_EXTRA, lastSeen);

    startActivity(intent);
    overridePendingTransition(R.anim.slide_from_right, R.anim.fade_scale_out);
  }

  @Override
  public void onSwitchToArchive() {
    Intent intent = new Intent(this, ConversationListArchiveActivity.class);
    startActivity(intent);
  }

  private void createGroup() {
    Intent intent = new Intent(this, GroupCreateActivity.class);
    startActivity(intent);
  }

  private void handleSwitchToArchive() {
    onSwitchToArchive();
  }

  private void handleDisplaySettings() {
    Intent preferencesIntent = new Intent(this, ApplicationPreferencesActivity.class);
    startActivity(preferencesIntent);
  }

  private void handleClearPassphrase() {
    Intent intent = new Intent(this, KeyCachingService.class);
    intent.setAction(KeyCachingService.CLEAR_KEY_ACTION);
    startService(intent);
  }

  private void handleImportExport() {
    startActivity(new Intent(this, ImportExportActivity.class));
  }

  private void handleMyIdentity() {
    if (activeSubscriptions.size() < 2) {
      // Frosted SMS: no SIM info yet (for example before SMS permission) means the default key.
      int subscriptionId = activeSubscriptions.isEmpty() ? -1 : activeSubscriptions.get(0).getSubscriptionId();
      handleMyIdentity(subscriptionId);
    }
  }

  /** Frosted SMS: offer once to save the fOTR sound key, so people find it. */
  private void maybePromptFotrSoundKey() {
    final android.content.SharedPreferences prefs = android.preference.PreferenceManager.getDefaultSharedPreferences(this);
    if (prefs.getBoolean("frosted_fotr_prompted", false)) return;
    int subscriptionId = activeSubscriptions.isEmpty() ? -1 : activeSubscriptions.get(0).getSubscriptionId();
    if (!org.smssecure.smssecure.crypto.IdentityKeyUtil.hasIdentityKey(this, subscriptionId)) return;
    prefs.edit().putBoolean("frosted_fotr_prompted", true).apply();
    new android.support.v7.app.AlertDialog.Builder(this)
        .setTitle(R.string.FotrKey_save_title)
        .setMessage(R.string.FotrKey_prompt_message)
        .setNegativeButton(R.string.FotrKey_later, null)
        .setPositiveButton(R.string.FotrKey_open_key_screen, (d, w) -> handleMyIdentity(subscriptionId))
        .show();
  }

  private void handleMyIdentity(int subscriptionId) {
    Intent intent = new Intent(this, ViewIdentityActivity.class);
    intent.putExtra("subscription_id", subscriptionId);
    startActivity(intent);
  }

  private void handleMarkAllRead() {
    new AsyncTask<Void, Void, Void>() {
      @Override
      protected Void doInBackground(Void... params) {
        DatabaseFactory.getThreadDatabase(ConversationListActivity.this).setAllThreadsRead();
        MessageNotifier.updateNotification(ConversationListActivity.this, masterSecret);
        return null;
      }
    }.execute();
  }

  private void initializeContactUpdatesReceiver() {
    observer = new ContentObserver(null) {
      @Override
      public void onChange(boolean selfChange) {
        super.onChange(selfChange);
        Log.w(TAG, "Detected android contact data changed, refreshing cache");
        RecipientFactory.clearCache();
        ConversationListActivity.this.runOnUiThread(new Runnable() {
          @Override
          public void run() {
            if (fragment != null && fragment.getView() != null && fragment.getListAdapter() != null) fragment.getListAdapter().notifyDataSetChanged();
          }
        });
      }
    };

    getContentResolver().registerContentObserver(ContactsContract.Contacts.CONTENT_URI,
                                                 true, observer);
  }

  boolean defaultPhone() {
    return org.smssecure.smssecure.util.Util.isDefaultSmsProvider(this);
  }

  /** True after Android or the user turned down the default SMS app request. */
  boolean smsRefused() { return smsRefused; }

  boolean phoneReady() {
    return defaultPhone() && org.smssecure.smssecure.permissions.Permissions.hasAll(this, PHONE_REQUIRED);
  }

  /** The missing permissions by the names Android's settings use, such as "SMS, Contacts". */
  String missingPhonePermissions() {
    java.util.Set<String> missing = new java.util.LinkedHashSet<>();
    for (String permission : PHONE_REQUIRED) {
      if (!org.smssecure.smssecure.permissions.Permissions.hasAll(this, permission)) {
        missing.add(permission.endsWith("CONTACTS") ? "Contacts" : permission.endsWith("PHONE_STATE") ? "Phone" : "SMS");
      }
    }
    return android.text.TextUtils.join(", ", missing);
  }

  void optInPhone() {
    if (!defaultPhone()) {
      try {
        startActivityForResult(org.smssecure.smssecure.util.DefaultSmsApp.requestIntent(this), PHONE_ROLE);
      } catch (Exception unavailable) {
        android.widget.Toast.makeText(this, "Choose Frozen Messenger in Android’s default SMS settings, if available.", android.widget.Toast.LENGTH_LONG).show();
      }
      return; // Never request sensitive permissions before Android confirms the role.
    }
    if (!phoneReady()) {
      android.support.v4.app.ActivityCompat.requestPermissions(this, PHONE_REQUIRED, PHONE_PERMS);
    } else if (home != null) {
      home.refreshPhone();
    }
  }

  void ensurePhoneFragment() {
    if (!phoneReady() || fragment != null) return;
    activeSubscriptions = SubscriptionManagerCompat.from(this).updateActiveSubscriptionInfoList();
    org.smssecure.smssecure.util.dualsim.DualSimUtil.generateKeysIfDoNotExist(this, masterSecret, activeSubscriptions, false);
    fragment = initFragment(R.id.frozen_phone, new ConversationListFragment(), masterSecret, dynamicLanguage.getCurrentLocale());
    if (observer == null) initializeContactUpdatesReceiver();
  }

  void disablePhoneFragment() {
    if (observer != null) {
      getContentResolver().unregisterContentObserver(observer);
      observer = null;
    }
    if (fragment != null) {
      getSupportFragmentManager().beginTransaction().remove(fragment).commitNowAllowingStateLoss();
      fragment = null;
    }
  }

  @Override public void onRequestPermissionsResult(int request, @NonNull String[] permissions, @NonNull int[] results) {
    super.onRequestPermissionsResult(request, permissions, results);
    if (request == PHONE_PERMS && home != null) home.refreshPhone();
  }

  /** Android blocks SMS for apps installed outside a store until this is allowed on the app's settings page. */
  void openAppSettings() {
    try {
      startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                               android.net.Uri.fromParts("package", getPackageName(), null)));
    } catch (android.content.ActivityNotFoundException e) {
      android.widget.Toast.makeText(this, "Open Android Settings, then Apps, then Frozen Messenger.", android.widget.Toast.LENGTH_LONG).show();
    }
  }

  void openFrostIdentity(int sub) { handleMyIdentity(sub); }

  @Override public void onBackPressed() {
    if (home==null || !home.back()) super.onBackPressed();
  }

  @Override protected void onActivityResult(int request, int result, Intent data) {
    if (request == PHONE_ROLE) {
      // Go straight on to the permissions the role didn't bring. If the role was refused, the setup screen says why.
      smsRefused = !defaultPhone();
      android.util.Log.i("FrozenSms", "SMS role result " + result + ", role held " + !smsRefused);
      if (!smsRefused && !phoneReady()) optInPhone();
      if (home != null) home.refreshPhone();
      return;
    }
    if (home==null || !home.result(request,result,data)) super.onActivityResult(request,result,data);
  }
}
