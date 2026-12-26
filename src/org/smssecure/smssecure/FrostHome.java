package org.smssecure.smssecure;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.Build;
import android.provider.ContactsContract.CommonDataKinds.Phone;
import android.support.v7.app.AlertDialog;
import android.text.InputType;
import android.text.SpannableString;
import android.text.style.ForegroundColorSpan;
import android.text.style.RelativeSizeSpan;
import android.text.style.StyleSpan;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.DecelerateInterpolator;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import java.security.MessageDigest;
import java.util.Arrays;
import org.json.JSONObject;
import org.smssecure.smssecure.crypto.*;
import org.smssecure.smssecure.crypto.storage.SilencePqStore;
import org.smssecure.smssecure.util.Base64;

/** A shared shell, with no JavaScript access to SMS, keys, file paths or Android intents. */
final class FrostHome {
  private static final int OPEN=0x3E10, SAVE=0x3E11, CHAT_PICK=0x3E12, CHAT_SAVE=0x3E13, CHAT_CONTACT=0x3E14;
  private static final int MAX_CHAT_BACKUP=4*1024*1024;
  private static final int GOLD=0xffffcc1a, LINE=0xffc39a2c, INK=0xff0a0a0c;
  private static final String NAMES="https://me.finux.tech";
  private static final String HOST="appassets.androidplatform.net";
  private final ConversationListActivity a;
  private final MasterSecret master;
  private final int sub;
  private final FotrKeyFlow keyFlow;
  private final FrostAudioFlow audio;
  private String localAlias, address;
  private final LinearLayout root,bar,online;
  private final FrameLayout phone,tabs;
  private final View marker;
  private WebView web;
  private DirectChat direct;
  private final LinearLayout inbox;
  private boolean menu;
  private byte[] pending, pendingChatBackup;
  private ValueCallback<Uri[]> pendingChatFile;
  private int selected;
  private boolean unlocked=true,closed,busy;

  FrostHome(ConversationListActivity activity, MasterSecret secret, int subscription) {
    a=activity; master=secret; sub=subscription;
    keyFlow=new FotrKeyFlow(a,master,sub);
    audio=new FrostAudioFlow(a,master,sub);
    root=column(); bar=column(); bar.setOrientation(LinearLayout.HORIZONTAL);
    phone=new FrameLayout(a); phone.setId(R.id.frozen_phone);
    root.setBackground(new GradientDrawable(GradientDrawable.Orientation.TL_BR,new int[]{0xff2a2412,INK,INK,0xff141926}));
    inbox=column(); online=column();
    tabs=new FrameLayout(a); tabs.setBackground(pill(0xcc121216,LINE));
    marker=new View(a); marker.setBackground(pill(GOLD,GOLD));
    tabs.addView(marker,new FrameLayout.LayoutParams(0,-1)); tabs.addView(bar,-1,-1);
    LinearLayout.LayoutParams tabSpace=new LinearLayout.LayoutParams(-1,dp(50));
    tabSpace.setMargins(dp(14),dp(8),dp(14),dp(8));
    root.addView(tabs,tabSpace);
    root.addView(phone,new LinearLayout.LayoutParams(-1,0,1));
    root.addView(online,new LinearLayout.LayoutParams(-1,0,1));
    root.addView(inbox,new LinearLayout.LayoutParams(-1,0,1));
    inbox.setVisibility(View.GONE);
    String[] names={"Phone","Meta","Chat"};
    for(int i=0;i<names.length;i++){
      final int index=i;
      TextView tab=label(names[i]); tab.setGravity(17); tab.setPadding(0,0,0,0);
      tab.setOnClickListener(v->select(index));
      bar.addView(tab,new LinearLayout.LayoutParams(0,-1,1));
    }
    bar.addOnLayoutChangeListener((v,l,t,r,b,ol,ot,or,ob)->{if(r-l!=or-ol)v.post(()->mark(false));});
    // The tabs give their space to the keyboard while someone types.
    root.getViewTreeObserver().addOnGlobalLayoutListener(()->{
      Rect seen=new Rect(); root.getWindowVisibleDisplayFrame(seen);
      int want=root.getRootView().getHeight()-seen.bottom>dp(160)?View.GONE:View.VISIBLE;
      if(tabs.getVisibility()!=want)tabs.setVisibility(want);
    });
    a.setContentView(root); select(homeTab());
  }
  private int dp(int n){return Math.round(n*a.getResources().getDisplayMetrics().density);}
  private LinearLayout column(){ LinearLayout l=new LinearLayout(a); l.setOrientation(LinearLayout.VERTICAL); return l; }
  private GradientDrawable pill(int fill,int line){
    GradientDrawable d=new GradientDrawable(); d.setColor(fill); d.setCornerRadius(dp(28)); d.setStroke(dp(1),line); return d;
  }
  private Drawable pressable(GradientDrawable shape){
    return Build.VERSION.SDK_INT<21?shape:new RippleDrawable(ColorStateList.valueOf(0x55ffffff),shape,pill(Color.WHITE,Color.WHITE));
  }
  /** Slides the gold marker under the selected tab. */
  private void mark(boolean slide){
    int width=bar.getWidth()/bar.getChildCount();
    if(width==0)return;
    if(marker.getLayoutParams().width!=width){marker.getLayoutParams().width=width;marker.requestLayout();}
    marker.animate().translationX(width*selected).setDuration(slide?240:0).setInterpolator(new DecelerateInterpolator(2));
  }
  /** A short first line, set apart by a blank one, is the heading. */
  private CharSequence styled(String s){
    int end=s.indexOf("\n\n");
    if(end<1||end>40)return s;
    SpannableString text=new SpannableString(s);
    text.setSpan(new StyleSpan(Typeface.BOLD),0,end,0);
    text.setSpan(new RelativeSizeSpan(1.3f),0,end,0);
    text.setSpan(new ForegroundColorSpan(0xffffe9a3),0,end,0);
    return text;
  }
  private TextView label(String s){TextView t=new TextView(a); t.setText(styled(s)); t.setTextSize(16); t.setLineSpacing(0,1.15f); t.setTextColor(0xfff2efe6); t.setPadding(dp(20),dp(14),dp(20),dp(10));return t;}
  private void action(LinearLayout box,String title,View.OnClickListener listener){
    // The first button on a screen is the main one.
    boolean main=box.getTag()==null; box.setTag(title);
    TextView t=label(title); t.setTextColor(main?0xff16130a:0xffffdc6b); t.setTypeface(Typeface.DEFAULT_BOLD);
    t.setBackground(pressable(main?pill(GOLD,GOLD):pill(0x99121216,LINE)));
    t.setGravity(android.view.Gravity.CENTER); t.setPadding(dp(18),dp(10),dp(18),dp(10));
    t.setMinHeight(dp(54)); t.setOnClickListener(listener); t.setFocusable(true);
    LinearLayout.LayoutParams space=new LinearLayout.LayoutParams(-1,-2);
    space.setMargins(dp(16),dp(6),dp(16),dp(6)); box.addView(t,space);
  }
  private void note(String s){if(!closed)Toast.makeText(a,s,Toast.LENGTH_LONG).show();}
  /** Texts once SMS is on; Chat until then, so nobody lands on the SMS setup screen without asking for it. */
  private int homeTab(){return a.phoneReady()?0:2;}
  /** Back closes Identity and backup, returns to the home tab, then leaves the app. */
  boolean back(){
    if(menu){select(selected);return true;}
    int home=homeTab();
    if(selected==home)return false;
    select(home);
    return true;
  }
  boolean phoneVisible(){return selected==0 && a.phoneReady();}
  void refreshPhone(){
    if(closed)return;
    boolean now=a.phoneReady();
    if(!now) a.disablePhoneFragment();
    if(selected==0) select(0);
  }
  void close(){audio.close(); closed=true; unlocked=false; pending=null; removeWeb();}
  private void removeWeb(){
    if(direct!=null){direct.close();direct=null;}
    inbox.removeAllViews();
    online.removeAllViews();
    if(pendingChatFile!=null){pendingChatFile.onReceiveValue(null);pendingChatFile=null;}
    wipe(pendingChatBackup);pendingChatBackup=null;
    if(web!=null){web.stopLoading();web.destroy();web=null;}
  }
  private void select(int index){showTab(index,false);}
  private void showTab(int index,boolean settings){
    if(closed)return;
    if(!unlocked||(selected==1 && direct==null))removeWeb();
    selected=index; menu=settings; mark(true);
    online.removeAllViews();
    inbox.setVisibility(View.GONE);
    boolean phoneReady=a.phoneReady();
    boolean showPhone=index==0 && phoneReady;
    phone.setVisibility(showPhone?View.VISIBLE:View.GONE);
    online.setVisibility(showPhone?View.GONE:View.VISIBLE);
    if(showPhone) a.ensurePhoneFragment();
    else if(!phoneReady) a.disablePhoneFragment();
    for(int i=0;i<3;i++){
      TextView t=(TextView)bar.getChildAt(i);
      t.setSelected(i==index); t.setTypeface(Typeface.DEFAULT_BOLD);
      t.setTextColor(i==index?0xff16130a:0xffeee6d3);
    }
    a.invalidateOptionsMenu();
    View shown=showPhone?phone:online;
    shown.setAlpha(0f); shown.setTranslationY(dp(14));
    shown.animate().alpha(1f).translationY(0).setDuration(260).setInterpolator(new DecelerateInterpolator(2));
    if(showPhone)return;
    ScrollView scroll=new ScrollView(a); LinearLayout box=column();
    scroll.addView(box); online.addView(scroll,-1,-1);
    if(index==0){
      phoneSetup(box);
      return;
    }
    // Everything here works with the identity made on this phone. A WAV is only a backup, and opening one shows its name.
    if(index==2&&settings){
      box.addView(label("Identity and backup\n\nYour identity is already on this phone. You don’t need an account. Save a backup in case you lose the phone."));
      action(box,"Create Qoin.me / Frost.me WAV",v->keyFlow.startNamedSave());
      action(box,"Open private WAV (device or Drive)",v->pick());
      action(box,"Restore identity from another phone’s WAV",v->keyFlow.startRestore());
      action(box,"Link a Frost.me key or save a backup",v->a.openFrostIdentity(sub));
      action(box,"Export public Frost.me contact card",v->prompt(true));
      if(localAlias==null)action(box,"My .frostchain link",v->frostchainLink());
      return;
    }
    if(index==2){
      if(localAlias!=null)aliasCard(box);
      box.addView(label("Text anyone. When they have Frozen Messenger too, your texts to each other become encrypted."));
      action(box,"Text someone",v->select(0));
      action(box,"Share my FrostOpus key",v->audio.shareOpus());
      action(box,"Import FrostOpus key",v->audio.pickOpus());
      action(box,"Remove a trusted contact",v->audio.removeContact());
      action(box,"Identity and backup",v->showTab(2,true));
      box.addView(label("Frozen Messenger · "+BuildConfig.VERSION_NAME));
      return;
    }
    box.addView(label("Meta · Encrypted audio\n\nTurn a message into a sound file and send it in Messenger like any other audio. Facebook can hear it, but only the person you made it for can open it. Swap audio addresses first."));
    action(box,"Send encrypted audio",v->audio.compose());
    action(box,"Open audio from Messenger",v->audio.pick());
    action(box,"Share my audio address",v->audio.shareAddress());
    action(box,"Remove an audio contact",v->audio.removeContact());
    box.addView(label("Meta · Messenger\n\nUse Facebook via Tor Browser or choose ordinary Messenger explicitly. Neither one encrypts what you type there; the current onion login is unverified."));
    action(box,"Facebook via Tor Browser",v->openFacebookTor());
    action(box,"Open Messenger normally",v->{
      try{a.startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse("https://www.messenger.com/")));}
      catch(Exception e){note("No browser or Messenger app found.");}
    });
  }
  private void aliasCard(LinearLayout box){
    box.setTag(""); // the main button comes after this card
    box.addView(label(localAlias+".frostchain\n"+localAlias+".qoin.me  /  "+localAlias+".frost.me\n\n"
        +(address!=null?"Receive address\n"+address:"No receive address yet. “My .frostchain link” makes one.")));
    action(box,"My .frostchain link",v->frostchainLink());
    action(box,"Hide my name",v->{localAlias=null;address=null;select(selected);});
    box.setTag(null);
  }
  /** Steps for turning carrier texts on, with the reason when Android is the one refusing. */
  private void phoneSetup(LinearLayout box){
    boolean blocked=Build.VERSION.SDK_INT>=33&&(a.smsRefused()||InstallSource.blocksSms(a))&&!a.defaultPhone();
    box.addView(label("Encrypted texts\n\nText anyone from here. When the other person has Frozen Messenger too, encryption turns on by itself after your first texts to each other. Chat works without this."));
    if(a.defaultPhone()){
      box.addView(label("Frozen Messenger is your SMS app. Android still has to allow: "+a.missingPhonePermissions()+"."));
      action(box,"Grant Phone permissions",v->a.optInPhone());
      box.addView(label("If nothing happens when you tap it, open the app settings, tap Permissions, and allow each one there."));
      action(box,"Open app settings",v->a.openAppSettings());
    }else action(box,"Choose Frozen Messenger as default SMS app",v->a.optInPhone());
    if(blocked){
      box.addView(label(InstallSource.blocksSms(a)
          ?"Android blocks SMS for this copy, because it was installed from a browser or a file. To allow it, tap the button above once and let Android refuse. Then:"
          :"If Android says the app was denied access to SMS:"));
      action(box,"Open app settings",v->a.openAppSettings());
      box.addView(label("There, tap ⋮ at the top right, then “Allow restricted settings”. Come back and tap the button at the top again.\n\nNo ⋮ menu? Save your WAV, uninstall this copy and install it with Obtainium instead."));
      action(box,"Copy the Obtainium link",v->{
        ((android.content.ClipboardManager)a.getSystemService(android.content.Context.CLIPBOARD_SERVICE))
            .setPrimaryClip(android.content.ClipData.newPlainText("Frozen Messenger",InstallSource.DOWNLOAD));
        note("Link copied. Paste it under Add App in Obtainium.");
      });
    }
    action(box,"Continue to Chat without SMS",v->select(2));
  }
  /** Shares the link if the site shows this name with this phone's own address. Otherwise opens the page that makes both. */
  private void frostchainLink(){
    if(busy||!unlocked)return;
    final String name=localAlias, mine=address;
    final String page=NAMES+"/"+(name==null?"":"#"+name);
    if(name==null||mine==null){openNames(page);return;}
    busy=true;
    new Thread(()->{
      int status=0; String theirs=null;
      java.net.HttpURLConnection c=null;
      try{
        c=(java.net.HttpURLConnection)new java.net.URL(NAMES+"/api/names/"+name).openConnection();
        c.setConnectTimeout(8000);c.setReadTimeout(8000);
        status=c.getResponseCode();
        if(status==200){
          ByteArrayOutputStream body=new ByteArrayOutputStream();byte[] part=new byte[4096];int n;
          try(InputStream in=c.getInputStream()){while((n=in.read(part))>0&&body.size()<65536)body.write(part,0,n);}
          theirs=new JSONObject(body.toString("UTF-8")).optString("address");
        }
      }catch(Exception e){status=0;}
      finally{if(c!=null)c.disconnect();}
      final int code=status; final boolean same=mine.equals(theirs);
      a.runOnUiThread(()->{
        busy=false;
        if(closed||!unlocked)return;
        if(same)a.startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT,NAMES+"/"+name),"Share your link"));
        else if(code==200)note("Someone else has "+name+".frostchain. Choose another name in a new WAV.");
        else if(code==404||code==410)openNames(page);
        else note("Can’t reach the name site. Try again later.");
      });
    },"FrostchainName").start();
  }
  private void openNames(String page){
    note("Choose “Use the WAV I already have” and pick this phone’s WAV.");
    try{a.startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(page)));}
    catch(Exception e){note("No browser found.");}
  }
  private void openFacebookTor(){
    // Start at the official HTTPS domain inside Tor Browser; let its own
    // authenticated onion discovery identify any onion service. Never fall
    // back to a normal browser without a separate user action.
    try{
      a.startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse("https://www.facebook.com/"))
          .setPackage("org.torproject.torbrowser").addCategory(Intent.CATEGORY_BROWSABLE));
    }catch(android.content.ActivityNotFoundException e){
      note("Tor Browser is not installed. Install it from the Tor Project, then try again.");
    }
  }
  private void pick(){
    if(busy)return;
    try{a.startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("audio/*"),OPEN);}
    catch(Exception e){note("No document picker available.");}
  }
  private void prompt(boolean card){
    EditText field=new EditText(a);field.setSingleLine(true);
    field.setHint(card?"yourname.frost.me":"user@provider.example");
    if(card && localAlias!=null) field.setText(localAlias+".frost.me");
    new AlertDialog.Builder(a).setTitle(card?"Public identity name":(selected==1?"Gateway contact JID":"Full XMPP username"))
      .setMessage(card?"This public card contains a self-asserted name and public keys only. It contains no phone number. A name alone does not prove ownership.":(selected==1?"Use a gateway configured with your XMPP provider.":"Enter their full address, including the server."))
      .setView(field).setNegativeButton(android.R.string.cancel,null)
      .setPositiveButton(android.R.string.ok,(d,w)->{
        String s=field.getText().toString().trim();
        if(card)exportCard(s);
        else if(s.matches("[a-zA-Z0-9._+=-]{1,128}@[a-zA-Z0-9.-]{1,190}"))chat(s);
        else note("Enter a full XMPP address.");
      }).show();
  }
  private void exportCard(String name){
    if(!unlocked||busy)return;
    busy=true;
    new Thread(()->{
      byte[] seed=null;
      try{
        seed=new SilencePqStore(a,master,sub).loadOwnPqIdentitySeed();
        byte[] file=FrozenMe.issue(name,IdentityKeyUtil.getIdentityKey(a,sub).serialize(),seed);
        a.runOnUiThread(()->{
          if(closed||!unlocked)return;
          pending=file;
          try{a.startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE).setType("application/octet-stream")
            .putExtra(Intent.EXTRA_TITLE,name+".card"),SAVE);}
          catch(Exception e){pending=null;note("No document picker available.");}
        });
      }catch(Exception e){a.runOnUiThread(()->note("Check the lowercase .frost.me name and local identity."));}
      finally{wipe(seed);a.runOnUiThread(()->busy=false);}
    }).start();
  }
  private static void wipe(byte[] value){if(value!=null)Arrays.fill(value,(byte)0);}
  boolean result(int request,int result,Intent data){
    if(keyFlow.onActivityResult(request,result,data)||audio.onActivityResult(request,result,data))return true;
    if(request==CHAT_PICK){
      ValueCallback<Uri[]> cb=pendingChatFile;pendingChatFile=null;
      if(cb!=null){
        Uri picked=result==Activity.RESULT_OK&&data!=null?data.getData():null;
        cb.onReceiveValue(picked!=null&&"content".equals(picked.getScheme())?new Uri[]{picked}:null);
      }
      return true;
    }
    if(request==CHAT_CONTACT){
      Uri picked=result==Activity.RESULT_OK&&data!=null?data.getData():null;
      if(picked!=null&&"content".equals(picked.getScheme()))usePickedNumber(picked);
      return true;
    }
    if(request==CHAT_SAVE){
      byte[] bytes=pendingChatBackup;pendingChatBackup=null;
      Uri dest=result==Activity.RESULT_OK&&data!=null?data.getData():null;
      if(bytes==null||dest==null||!"content".equals(dest.getScheme())||closed||!unlocked){wipe(bytes);return true;}
      new Thread(()->{
        try(OutputStream out=a.getContentResolver().openOutputStream(dest,"wt")){
          if(out==null)throw new IOException("No output stream");
          out.write(bytes);out.flush();
          a.runOnUiThread(()->note("Encrypted Chat backup saved."));
        }catch(Exception e){a.runOnUiThread(()->note("Chat backup save failed."));}
        finally{wipe(bytes);}
      },"ChatBackup").start();
      return true;
    }
    if(request!=OPEN&&request!=SAVE)return false;
    byte[] file=pending;pending=null;
    if(result!=Activity.RESULT_OK||data==null||data.getData()==null)return true;
    Uri uri=data.getData();
    if(!"content".equals(uri.getScheme()))return true;
    if(request==SAVE){
      if(file==null||!unlocked){note("Please export again.");return true;}
      new Thread(()->{
        try(OutputStream out=a.getContentResolver().openOutputStream(uri,"wt")){
          out.write(file);out.flush();
        }catch(Exception e){a.runOnUiThread(()->note("Export failed."));return;}
        a.runOnUiThread(()->note("Public contact card saved locally."));
      }).start();return true;
    }
    EditText field=new EditText(a);
    field.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_PASSWORD);
    if(Build.VERSION.SDK_INT>=26)field.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
    BaseActionBarActivity.showWithoutScreenshots(new AlertDialog.Builder(a).setTitle("Backup password (or legacy 25 words)").setView(field)
      .setNegativeButton(android.R.string.cancel,null).setPositiveButton("Unlock",(d,w)->{
        char[] pass=new char[field.length()];field.getText().getChars(0,pass.length,pass,0);field.getText().clear();
        busy=true;
        new Thread(()->{
          boolean match=false;
          String[] alias=new String[1];
          try(InputStream in=a.getContentResolver().openInputStream(uri)){
            match=FotrKeyFlow.matchesLocal(a,master,sub,in,pass,alias);
          }catch(Exception ignored){}
          finally{Arrays.fill(pass,'\0');}
          final boolean ok=match;
          final String receive=match?FotrKeyFlow.receiveAddress(a,master,sub):null;
          a.runOnUiThread(()->{busy=false;if(closed)return;if(!ok){note("That password didn’t open this WAV, or it holds a different identity. To move an identity from another phone, use Restore identity.");return;}localAlias=alias[0];address=receive;unlocked=true;select(selected);});
        }).start();
      }).create());
    return true;
  }
  /** The system picker grants access to this one row, so no contacts permission is needed. */
  private void usePickedNumber(Uri row){
    final WebView target=web;
    if(target==null)return;
    new Thread(()->{
      String number=null;
      try(Cursor c=a.getContentResolver().query(row,new String[]{Phone.NORMALIZED_NUMBER,Phone.NUMBER},null,null,null)){
        if(c!=null&&c.moveToFirst())number=c.isNull(0)?c.getString(1):c.getString(0);
      }catch(Exception ignored){}
      final String value=number;
      a.runOnUiThread(()->{
        if(closed||!unlocked||web!=target||!localChatPage(target.getUrl()))return;
        if(value==null){note("Could not read that contact's number.");return;}
        target.evaluateJavascript("window.frostedPhone && window.frostedPhone.picked("+JSONObject.quote(value)+")",null);
      });
    },"PickedNumber").start();
  }
  private WebResourceResponse resource(String url){
    Uri uri=Uri.parse(url);
    if(!HOST.equals(uri.getHost()))return "https".equals(uri.getScheme())?null:empty();
    if(!"https".equals(uri.getScheme()))return empty();
    String path=uri.getPath();
    if(path==null||!path.matches("/[a-zA-Z0-9_./-]+")||path.contains(".."))return empty();
    String type=path.endsWith(".js")?"application/javascript":path.endsWith(".css")?"text/css":
        path.endsWith(".wasm")?"application/wasm":path.endsWith(".json")?"application/json":
        path.endsWith(".html")?"text/html":path.endsWith(".ttf")?"font/ttf":
        path.endsWith(".svg")?"image/svg+xml":"image/png";
    try{return new WebResourceResponse(type,null,a.getAssets().open("frosted"+path));}
    catch(IOException e){return empty();}
  }
  private WebResourceResponse empty(){return new WebResourceResponse("text/plain","UTF-8",new ByteArrayInputStream(new byte[0]));}
  private void chat(String gateway){
    if(!unlocked)return;
    if(Build.VERSION.SDK_INT<28){note("Online chat requires Android 9 or newer.");return;}
    removeWeb();
    LinearLayout surface=selected==2?inbox:online;
    if(gateway!=null && selected==1)surface.addView(label("Gateway · Messages may be readable by the bridge."));
    if(selected==2){
      LinearLayout controls=column(); controls.setOrientation(LinearLayout.HORIZONTAL);
      surface.addView(controls,-1,-2);
      nativeChatAction(controls,"New chat",v->web.evaluateJavascript("window.newConversation && window.newConversation()",null));
      nativeChatAction(controls,"Quantum",v->{if(direct!=null)direct.open();});
      nativeChatAction(controls,"Account",v->showTab(2,true));
    }
    web=new WebView(a); web.setBackgroundColor(INK);
    if(selected==2)direct=new DirectChat(a,audio,master,sub,web);
    WebSettings settings=web.getSettings();
    settings.setAllowFileAccess(false); settings.setAllowContentAccess(false);
    settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    settings.setDomStorageEnabled(true);settings.setJavaScriptEnabled(true);
    settings.setGeolocationEnabled(false);
    settings.setMediaPlaybackRequiresUserGesture(true);
    // The bridge receives bounded ciphertext for native verification, writes a user-selected backup through Android SAF and
    // opens the system contact picker, which returns one number the user taps.
    // It also signs phone directory requests with a key that stays in Android's keystore.
    // It does not expose SMS, private keys, paths or account credentials.
    web.addJavascriptInterface(new ChatBackupBridge(web),"FrostedBackup");
    web.setWebChromeClient(new WebChromeClient(){
      @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> callback,FileChooserParams params){
        if(view!=web||closed||!unlocked||selected!=2){callback.onReceiveValue(null);return true;}
        if(pendingChatFile!=null)pendingChatFile.onReceiveValue(null);
        pendingChatFile=callback;
        try{a.startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(pickType(params)),CHAT_PICK);}
        catch(Exception e){pendingChatFile=null;callback.onReceiveValue(null);note("No file picker available.");}
        return true;
      }
    });
    web.setWebViewClient(new WebViewClient(){
      @Override public WebResourceResponse shouldInterceptRequest(WebView v,String url){return resource(url);}
      @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest request){
        // The page itself never navigates. A tapped web link may open outside the app.
        if(v==web&&request.isForMainFrame()&&request.hasGesture())confirmLink(request.getUrl());
        return true;
      }
    });
    surface.addView(web,new LinearLayout.LayoutParams(-1,0,1));
    web.loadUrl("https://"+HOST+"/index.html"+(gateway==null?"":"?gateway="+Uri.encode(gateway)));
  }
  private void nativeChatAction(LinearLayout row,String title,View.OnClickListener listener){
    TextView t=label(title); t.setTextColor(0xffffdc6b); t.setGravity(17); t.setMinHeight(dp(48)); t.setFocusable(true);
    t.setPadding(dp(4),dp(6),dp(4),dp(6));t.setTextSize(14);t.setOnClickListener(listener);
    row.addView(t,new LinearLayout.LayoutParams(0,-2,1));
  }
  /** Chat asks for sound keys and for pictures; show the files that fit. */
  private static String pickType(WebChromeClient.FileChooserParams params){
    String asked=Arrays.toString(params.getAcceptTypes());
    return asked.contains("audio")||asked.contains(".wav")||asked.contains(".opus")?"audio/*":asked.contains("image")?"image/*":"*/*";
  }
  /** Links come from other people, so show where one leads before leaving the app. */
  private void confirmLink(Uri link){
    if(closed||!unlocked||link.getHost()==null||HOST.equals(link.getHost())||!"https".equals(link.getScheme()))return;
    new AlertDialog.Builder(a).setTitle("Open "+link.getHost()+"?").setMessage(link.toString())
      .setNegativeButton(android.R.string.cancel,null)
      .setPositiveButton("Open",(d,w)->{
        try{a.startActivity(new Intent(Intent.ACTION_VIEW,link).addCategory(Intent.CATEGORY_BROWSABLE));}
        catch(Exception e){note("No app can open this link.");}
      }).show();
  }
  private static boolean localChatPage(String url){
    if(url==null)return false;
    Uri u=Uri.parse(url);
    return "https".equals(u.getScheme())&&HOST.equals(u.getHost())&&"/index.html".equals(u.getPath());
  }
  private final class ChatBackupBridge{
    private final WebView sender;
    ChatBackupBridge(WebView sender){this.sender=sender;}
    @JavascriptInterface public void receiveDirect(String me,String peer,String packet){
      if(packet==null||packet.length()>16000||me==null||peer==null||me.length()>320||peer.length()>320)return;
      a.runOnUiThread(()->{
        if(!closed&&unlocked&&web==sender&&direct!=null&&localChatPage(sender.getUrl()))direct.receive(me,peer,packet);
      });
    }
    /** This phone's public key, or "" if it can't make one. */
    @JavascriptInterface public String deviceKey(){
      if(closed||!unlocked||web!=sender)return "";
      try{return DeviceKey.publicKey();}catch(Exception e){return "";}
    }
    /** Signs phone directory requests only; DeviceKey adds a fixed prefix. */
    @JavascriptInterface public String signRequest(String request){
      if(closed||!unlocked||web!=sender||request==null||request.length()>4096)return "";
      try{return DeviceKey.sign(request);}catch(Exception e){return "";}
    }
    @JavascriptInterface public void pickContact(){
      a.runOnUiThread(()->{
        if(closed||!unlocked||web!=sender||selected!=2||!localChatPage(sender.getUrl()))return;
        try{a.startActivityForResult(new Intent(Intent.ACTION_PICK,Phone.CONTENT_URI),CHAT_CONTACT);}
        catch(Exception e){note("No contacts app available.");}
      });
    }
    @JavascriptInterface public void saveBackup(String base64){
      if(base64==null||base64.length()>MAX_CHAT_BACKUP*4/3+4)return;
      byte[] decoded;
      try{decoded=android.util.Base64.decode(base64,android.util.Base64.DEFAULT);}
      catch(IllegalArgumentException invalid){return;}
      if(decoded.length<44||decoded.length>MAX_CHAT_BACKUP||decoded[0]!='R'||decoded[1]!='I'||
          decoded[2]!='F'||decoded[3]!='F'||decoded[8]!='W'||decoded[9]!='A'||decoded[10]!='V'||decoded[11]!='E'){
        wipe(decoded);return;
      }
      a.runOnUiThread(()->{
        if(closed||!unlocked||web!=sender||selected!=2||pendingChatBackup!=null||
            !localChatPage(sender.getUrl())){wipe(decoded);return;}
        pendingChatBackup=decoded;
        try{a.startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE).setType("audio/wav")
            .putExtra(Intent.EXTRA_TITLE,"Frozen-Messenger-Chat-Backup.wav"),CHAT_SAVE);}
        catch(Exception e){wipe(pendingChatBackup);pendingChatBackup=null;note("No save location available.");}
      });
    }
  }
}
