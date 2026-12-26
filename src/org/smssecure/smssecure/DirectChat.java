package org.smssecure.smssecure;

import android.app.Activity;
import android.support.v7.app.AlertDialog;
import android.view.WindowManager;
import android.webkit.WebView;
import android.widget.*;
import android.util.Base64;
import java.util.*;
import java.util.concurrent.*;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;
import org.smssecure.smssecure.crypto.*;
import org.smssecure.smssecure.crypto.storage.SilencePqStore;

/** Native-only composer and session history. WebView routes ciphertext only. */
final class DirectChat {
  private final Activity a;
  private final FrostAudioFlow audio;
  private final MasterSecret master;
  private final int sub;
  private final WebView web;
  private final ThreadPoolExecutor worker=new ThreadPoolExecutor(1,1,5,TimeUnit.SECONDS,
      new ArrayBlockingQueue<Runnable>(8));
  private final LinkedHashMap<String,ArrayList<String>> threads=new LinkedHashMap<>();
  private String active;
  private TextView history;
  private ScrollView scroll;
  private AlertDialog dialog;
  private volatile boolean closed;
  DirectChat(Activity a, FrostAudioFlow audio, MasterSecret master,int sub,WebView web){
    this.a=a; this.audio=audio; this.master=master; this.sub=sub; this.web=web;
  }
  void close(){
    closed=true; worker.shutdownNow(); threads.clear();
    if(dialog!=null)dialog.dismiss();
  }
  private void note(String s){if(!closed)Toast.makeText(a,s,Toast.LENGTH_LONG).show();}
  private static boolean valid(String s){return s!=null&&s.matches("[a-z0-9._+=-]{1,128}@[a-z0-9.-]{1,190}");}
  private static String id(FrostAudio.Address addr){return Base64.encodeToString(addr.hash(),Base64.NO_WRAP);}
  private static String key(String me,String peer,FrostAudio.Address addr){return me+" "+peer+" "+id(addr);}
  private static String prefix(String from,String to){return "FROZEN-DIRECT-1\n"+from+"\n"+to+"\n";}
  private void append(String k,String line){
    if(closed)return;
    ArrayList<String> log=threads.get(k);
    if(log==null){
      if(threads.size()>=64)threads.remove(threads.keySet().iterator().next());
      log=new ArrayList<>(); threads.put(k,log);
    }
    if(log.size()>=50)log.remove(0);
    log.add(line);
    if(k.equals(active))render(); else note("New Quantum chat · tap Quantum to read");
  }
  private void render(){
    if(history==null)return;
    ArrayList<String> log=threads.get(active);
    history.setText(log==null?"No messages this session.":android.text.TextUtils.join("\n\n",log));
    final ScrollView view=scroll;
    view.post(()->view.fullScroll(android.view.View.FOCUS_DOWN));
  }
  private boolean work(Runnable job){
    try{worker.execute(job);return true;}catch(RejectedExecutionException full){note("Quantum inbox busy. Try again.");return false;}
  }
  private byte[] seed(){return new SilencePqStore(a,master,sub).loadOwnPqIdentitySeed();}
  private FrostAudio.Address own(byte[] seed){return FrostAudio.own(seed,IdentityKeyUtil.getIdentityKey(a,sub).serialize());}
  void open(){
    web.evaluateJavascript("window.frozenDirect && window.frozenDirect.account()",value->{
      if(closed)return;
      String me=value==null?"":value.replace("\"","");
      if(!valid(me)){note("Sign in to XMPP first.");return;}
      work(()->{
        TreeMap<String,FrostAudio.Address> contacts=audio.contacts();
        a.runOnUiThread(()->{if(!closed)menu(me,contacts);});
      });
    });
  }
  private void menu(String me,TreeMap<String,FrostAudio.Address> contacts){
    ArrayList<String> choices=new ArrayList<>();
    ArrayList<Runnable> actions=new ArrayList<>();
    for(String k:threads.keySet()){
      String[] parts=k.split(" ");
      if(!parts[0].equals(me))continue;
      for(Map.Entry<String,FrostAudio.Address> e:contacts.entrySet()){
        if(!id(e.getValue()).equals(parts[2]))continue;
        choices.add(e.getKey()+" · "+parts[1]);
        actions.add(()->thread(me,parts[1],e.getKey(),e.getValue()));
      }
    }
    choices.add("New Quantum chat"); actions.add(()->{
      if(contacts.isEmpty()){note("Import a verified public address first.");return;}
      String[] names=contacts.keySet().toArray(new String[0]);
      new AlertDialog.Builder(a).setTitle("Choose a verified key").setItems(names,(d,i)->{
        EditText field=new EditText(a);field.setSingleLine();field.setHint("friend@server");
        new AlertDialog.Builder(a).setTitle(names[i]+" · XMPP address").setView(field)
          .setPositiveButton("Open",(dd,w)->{
            String peer=field.getText().toString().trim().toLowerCase(Locale.ROOT);
            if(!valid(peer)||peer.equals(me)){note("Enter a different valid XMPP address.");return;}
            thread(me,peer,names[i],contacts.get(names[i]));
          }).setNegativeButton("Cancel",null).show();
      }).show();
    });
    choices.add("Share my FrostOpus key"); actions.add(audio::shareOpus);
    choices.add("Import FrostOpus key");actions.add(audio::pickOpus);
    new AlertDialog.Builder(a).setTitle("Quantum · online only").setItems(choices.toArray(new String[0]),
        (d,i)->actions.get(i).run()).setNegativeButton("Close",null).show();
  }
  private void thread(String me,String peer,String name,FrostAudio.Address target){
    if(closed)return;
    String k=key(me,peer,target);
    active=k;
    LinearLayout box=new LinearLayout(a);box.setOrientation(LinearLayout.VERTICAL);
    int pad=(int)(16*a.getResources().getDisplayMetrics().density);
    box.setPadding(pad,0,pad,pad);
    TextView title=new TextView(a);
    title.setText(peer+"\n"+FrostAudioFlow.safety(target)+"\nExperimental · both must be online. History clears when chat closes. No forward secrecy.");
    box.addView(title);
    history=new TextView(a);history.setPadding(0,pad,0,pad);
    scroll=new ScrollView(a);scroll.addView(history);box.addView(scroll,-1,10*pad);
    EditText field=new EditText(a);field.setHint("Write a private message");field.setMaxLines(3);
    field.setImeOptions(android.view.inputmethod.EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
    box.addView(field);
    dialog=new AlertDialog.Builder(a).setTitle("Quantum · "+name).setView(box)
        .setPositiveButton("Send",null).setNegativeButton("Done",null).create();
    if(dialog.getWindow()!=null)dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
    dialog.setOnDismissListener(d->{active=null;history=null;scroll=null;dialog=null;});
    dialog.show();render();
    Button send=dialog.getButton(AlertDialog.BUTTON_POSITIVE);
    send.setOnClickListener(v->{
      String text=field.getText().toString();
      if(text.trim().isEmpty()||text.getBytes(StandardCharsets.UTF_8).length>4096){note("Enter 1–4096 bytes.");return;}
      send.setEnabled(false);field.setEnabled(false);
      if(!work(()->{
        byte[] secret=null;
        try{
          secret=seed();
          byte[] body=(prefix(me,peer)+text).getBytes(StandardCharsets.UTF_8);
          byte[] bytes=FrostAudio.seal(secret,own(secret),target,3,System.currentTimeMillis(),body);
          String data=Base64.encodeToString(bytes,Base64.NO_WRAP);
          String js="window.frozenDirect && window.frozenDirect.send("+JSONObject.quote(me)+","+JSONObject.quote(peer)+","+JSONObject.quote(data)+")";
          a.runOnUiThread(()->{
            if(closed)return;
            web.evaluateJavascript(js,result->{
              if(closed)return;
              if("true".equals(result)){append(k,"You · submitted, delivery unconfirmed\n"+text);field.setText("");}
              else note("Not sent. Check your XMPP connection.");
              field.setEnabled(true);send.setEnabled(true);
            });
          });
        }catch(Exception ex){a.runOnUiThread(()->{field.setEnabled(true);send.setEnabled(true);note("Not sent. Check your identity.");});}
        finally{if(secret!=null)Arrays.fill(secret,(byte)0);}
      })){send.setEnabled(true);field.setEnabled(true);}
    });
  }
  void receive(String me,String peer,String data){
    if(closed||!valid(me)||!valid(peer)||me.equals(peer)||data==null||data.length()>16000||data.length()<7600)return;
    work(()->{
      byte[] secret=null;
      try{
        byte[] bytes=Base64.decode(data,Base64.NO_WRAP);
        long now=System.currentTimeMillis();
        TreeMap<String,FrostAudio.Address> known=audio.contacts();
        if(known.isEmpty())return;
        secret=seed();
        FrostAudio.Message msg=FrostAudio.open(secret,own(secret),known.values(),bytes);
        if(msg.sender==null||msg.kind!=3||msg.time<now-300000||msg.time>now+60000)return;
        String body=new String(msg.body,StandardCharsets.UTF_8), header=prefix(peer,me);
        if(!body.startsWith(header)||body.length()<=header.length()||body.length()>header.length()+4096)return;
        String token=Base64.encodeToString(java.security.MessageDigest.getInstance("SHA-256").digest(bytes),Base64.NO_WRAP);
        android.content.SharedPreferences seen=a.getSharedPreferences("frozen_direct_seen",0);
        synchronized(DirectChat.class){
          if(seen.contains(token))return;
          android.content.SharedPreferences.Editor edit=seen.edit();
          for(String old:seen.getAll().keySet())if(seen.getLong(old,0)<now-360000)edit.remove(old);
          if(!edit.putLong(token,now).commit())return;
        }
        String k=key(me,peer,msg.sender);
        a.runOnUiThread(()->append(k,peer+" · verified signature\n"+body.substring(header.length())));
      }catch(Exception ignored){ /* reject undeliverable or unauthenticated packets */ }
      finally{if(secret!=null)Arrays.fill(secret,(byte)0);}
    });
  }
}
