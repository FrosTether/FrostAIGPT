package org.smssecure.smssecure.database;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import org.smssecure.smssecure.notifications.MessageNotifier;
import org.smssecure.smssecure.service.KeyCachingService;

// Inspired by LibreSignal's ExpiringMessageManager. Only secure SMS bodies participate.
public final class FrostExpiry extends BroadcastReceiver {
  private static final ExecutorService queue=Executors.newSingleThreadExecutor();
  private static final String PREFIX="\u001eFME1:";
  private static final int[] seconds={0,300,3600,86400,604800};
  private static final String[] labels={"Off","5 minutes","1 hour","1 day","7 days"};
  private static SharedPreferences prefs(Context c){return c.getSharedPreferences("frost_timers",0);}
  public static int timer(Context c,long thread){
    int i=prefs(c).getInt("t"+thread,0);
    return i>=0&&i<seconds.length?i:0;
  }
  public static String label(Context c,long thread){return labels[timer(c,thread)];}
  public static void choose(android.app.Activity a,long thread){
    new android.support.v7.app.AlertDialog.Builder(a).setTitle("Disappearing encrypted texts")
       .setSingleChoiceItems(labels,timer(a,thread),(d,i)->{
         prefs(a).edit().putInt("t"+thread,i).apply();d.dismiss();
         android.widget.Toast.makeText(a,"New secure texts · "+labels[i]+". Timer starts on send or decryption. Copies can survive.",android.widget.Toast.LENGTH_LONG).show();
       }).setNegativeButton(android.R.string.cancel,null).show();
  }
  public static String encode(int timer,String body){
    return timer==0&&!body.startsWith(PREFIX)?body:PREFIX+timer+":"+body;
  }
  public static void receive(Context c,EncryptingSmsDatabase db,org.smssecure.smssecure.crypto.MasterSecret key,long id,String text){
    int i=0;
    for(int j=0;j<seconds.length;j++){
      String prefix=PREFIX+j+":";
      if(text.startsWith(prefix)){text=text.substring(prefix.length());i=j;break;}
    }
    db.updateMessageBody(key,id,text);
    if(i>0)schedule(c,id,i);
  }
  public static void schedule(Context c,long id,int mode){
    if(mode<=0||mode>=seconds.length)return;
    Context app=c.getApplicationContext();
    long when=System.currentTimeMillis()+1000L*seconds[mode];
    queue.execute(()->sweep(app,id,when));
  }
  public static void resume(Context c){
    Context app=c.getApplicationContext();queue.execute(()->sweep(app,-1,0));
  }
  @Override public void onReceive(Context c,Intent intent){
    PendingResult task=goAsync();Context app=c.getApplicationContext();
    queue.execute(()->{try{sweep(app,-1,0);}finally{task.finish();}});
  }
  private static void sweep(Context c,long id,long when){
    SmsDatabase sms=DatabaseFactory.getSmsDatabase(c);
    SQLiteDatabase db=sms.expiryDb();
    db.execSQL("CREATE TABLE IF NOT EXISTS frost_ttl(mid INTEGER PRIMARY KEY,tid INTEGER,stamp INTEGER,deadline INTEGER)");
    if(id>=0)db.execSQL("INSERT OR REPLACE INTO frost_ttl SELECT _id,thread_id,date,? FROM sms WHERE _id=?",new Object[]{when,id});
    long now=System.currentTimeMillis();
    boolean changed=false;
    try(Cursor rows=db.rawQuery("SELECT mid,tid,stamp FROM frost_ttl WHERE deadline<=?",new String[]{Long.toString(now)})){
      while(rows.moveToNext()){
        long msg=rows.getLong(0),thread=rows.getLong(1),stamp=rows.getLong(2);
        changed|=sms.expireIfSame(msg,thread,stamp);
        db.delete("frost_ttl","mid=?",new String[]{Long.toString(msg)});
      }
    }
    try(Cursor next=db.rawQuery("SELECT MIN(deadline) FROM frost_ttl",null)){
      if(next.moveToFirst()&&!next.isNull(0)){
        AlarmManager alarm=(AlarmManager)c.getSystemService(Context.ALARM_SERVICE);
        PendingIntent event=PendingIntent.getBroadcast(c,1317,new Intent(c,FrostExpiry.class),
            PendingIntent.FLAG_UPDATE_CURRENT | (android.os.Build.VERSION.SDK_INT>=23?PendingIntent.FLAG_IMMUTABLE:0));
        alarm.set(AlarmManager.RTC_WAKEUP,next.getLong(0),event);
      }
    }
    if(changed)MessageNotifier.updateNotification(c,KeyCachingService.getMasterSecret(c));
  }
}
