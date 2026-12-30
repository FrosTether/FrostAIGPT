package org.smssecure.smssecure.crypto;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;
import org.smssecure.smssecure.crypto.storage.*;
import org.smssecure.smssecure.protocol.KeyExchangeMessage;
import org.smssecure.smssecure.database.*;
import org.smssecure.smssecure.attachments.*;
import org.smssecure.smssecure.mms.OutgoingMediaMessage;
import org.smssecure.smssecure.providers.SingleUseBlobProvider;
import org.smssecure.smssecure.recipients.Recipients;
import org.smssecure.smssecure.sms.MessageSender;
import org.whispersystems.libsignal.SignalProtocolAddress;
import org.whispersystems.libsignal.StaleKeyExchangeException;
import org.whispersystems.libsignal.state.SessionRecord;
import java.io.*;
import java.nio.ByteBuffer;
import java.security.MessageDigest;
import java.util.*;

public final class OpusExchange {
  private static final int MAGIC=0x464f5031, SIG=4627, PUB=2592;
  // How long an invitation can be accepted. The other person may not open the app for hours.
  private static final long WINDOW=24*60*60*1000L;
  // While both people's invitations are this fresh, only one of them may be accepted.
  private static final long CROSSING=15*60*1000L;
  private static final class CrossedException extends IOException {}
  private static final byte[] ZERO=new byte[32];
  private static SharedPreferences prefs(Context c){return c.getSharedPreferences("frost_opus_v1",0);}
  private static void require(boolean valid)throws IOException{if(!valid)throw new IOException("Invalid exchange");}
  private static byte[] hash(byte[] data)throws Exception{return MessageDigest.getInstance("SHA-256").digest(data);}
  private static String code(byte[] bytes){return android.util.Base64.encodeToString(bytes,android.util.Base64.NO_WRAP);}
  private static byte[] asset(Context c,String n)throws IOException{
    try(InputStream in=c.getAssets().open("frostopus/carrier."+n)){
      ByteArrayOutputStream out=new ByteArrayOutputStream();
      int k;byte[] b=new byte[4096];while((k=in.read(b))!=-1)out.write(b,0,k);
      return out.toByteArray();
    }
  }
  private static FrostOpus codec(Context c)throws IOException{return new FrostOpus(asset(c,"opus"),asset(c,"wav"));}
  private static void say(Context c,String msg){
    new Handler(Looper.getMainLooper()).post(()->Toast.makeText(c,msg,Toast.LENGTH_LONG).show());
  }
  // Carry both halves of the original FQ2 wire representation inside the file.
  private static final class Inline implements PqRelay {
    byte[] input,output;
    public byte[] upload(byte[] data){output=data;return FrostedKeyRelay.referenceOf(data);}
    public byte[] fetch(byte[] ref){
      return input!=null && MessageDigest.isEqual(FrostedKeyRelay.referenceOf(input),ref)?input:null;
    }
  }
  private static byte[] build(KeyExchangeMessage msg, byte[] fq, byte[] prior,SilencePqStore store)throws Exception{
    byte[] k=msg.serialize();
    require(fq!=null && k.length<=2048 && fq.length<=10000);
    ByteBuffer b=ByteBuffer.allocate(4+8+32+4+k.length+fq.length+SIG);
    b.putInt(MAGIC).putLong(System.currentTimeMillis()).put(prior).putInt(k.length).put(k).put(fq);
    byte[] seed=store.loadOwnPqIdentitySeed();
    try{b.put(FrostedPqIdentity.sign(seed,Arrays.copyOf(b.array(),b.position())));}
    finally{Arrays.fill(seed,(byte)0);}
    return b.array();
  }
  private static final class Packet {
    KeyExchangeMessage msg;
    byte[] prior=new byte[32],blob,pk,digest;
    long created;
    Packet(byte[] raw)throws Exception{
      require(raw.length>48+SIG && raw.length<=20000);
      ByteBuffer b=ByteBuffer.wrap(raw);
      require(b.getInt()==MAGIC);
      created=b.getLong();
      long now=System.currentTimeMillis();
      require(created>=now-WINDOW&&created<=now+60000);
      b.get(prior);
      int n=b.getInt(); require(n>0&&n<=2048&&b.remaining()>n+SIG);
      byte[] bytes=new byte[n]; b.get(bytes);
      msg=new KeyExchangeMessage(bytes);
      boolean init=msg.isInitiate();
      require(msg.getFlags()==(init?KeyExchangeMessage.INITIATE_FLAG:KeyExchangeMessage.RESPONSE_FLAG));
      require(msg.getPqKey()==null && msg.getPqCiphertext()==null && msg.getPqKeySignature()==null);
      require(init==(Arrays.equals(prior,ZERO)));
      blob=new byte[b.remaining()-SIG];b.get(blob);
      int part=init?FrostedPq.PUBLIC_KEY_LENGTH+64:FrostedPq.CIPHERTEXT_LENGTH;
      require(blob.length==3+part+PUB+SIG && blob[0]=='F'&&blob[1]=='Q'&&blob[2]=='2');
      byte[] ref=init?msg.getPqKeyRef():msg.getPqCiphertextRef();
      require(ref!=null && MessageDigest.isEqual(FrostedKeyRelay.referenceOf(blob),ref));
      pk=Arrays.copyOfRange(blob,3+part,3+part+PUB);
      require(FrostedPqIdentity.verify(pk,Arrays.copyOf(raw,b.position()),Arrays.copyOfRange(raw,b.position(),raw.length)));
      digest=hash(raw);
    }
  }
  private static void send(Context c,MasterSecret master,Recipients to,int sub,long thread,byte[] bytes)throws Exception{
    byte[] file=codec(c).wrap(bytes);
    Attachment item=new UriAttachment(SingleUseBlobProvider.getInstance().createUri(file),
        "audio/ogg",AttachmentDatabase.TRANSFER_PROGRESS_DONE,file.length);
    OutgoingMediaMessage m=new OutgoingMediaMessage(to,"",Collections.singletonList(item),
        System.currentTimeMillis(),sub,ThreadDatabase.DistributionTypes.CONVERSATION);
    require(MessageSender.send(c,master,m,-1,true)==thread);
  }
  public static void start(Context ctx,MasterSecret master,Recipients to,int sub){
    final Context c=ctx.getApplicationContext();
    new Thread(()->{
      try{exchange(c,master,to,sub,DatabaseFactory.getThreadDatabase(c).getThreadIdFor(to),null);}
      catch(Exception e){say(c,"FrostOpus setup failed. No text key was sent.");}
    },"FrostOpusStart").start();
  }
  private static synchronized void exchange(Context c,MasterSecret master,Recipients to,int sub,long thread,Packet in)throws Exception{
    require(to.isSingleRecipient()&&!to.isGroupRecipient()&&!to.isEmailRecipient()&&thread>0);
    String number=to.getPrimaryRecipient().getNumber();
    String id=thread+"_"+sub;
    SharedPreferences p=prefs(c);
    SignalProtocolAddress address=new SignalProtocolAddress(number,1);
    SilenceSessionStore sessions=new SilenceSessionStore(c,master,sub);
    SilenceIdentityKeyStore ids=new SilenceIdentityKeyStore(c,master,sub);
    require(ids.getIdentityKeyPair()!=null);
    SilencePqStore store=new SilencePqStore(c,master,sub);
    Inline inline=new Inline();
    SessionBuilder builder=new SessionBuilder(sessions,new SilencePreKeyStore(c,master,sub),
        new SilencePreKeyStore(c,master,sub),ids,address);
    builder.setPqRelay(inline);builder.setPqStore(store);
    if(in==null){
      byte[] raw=build(builder.process(),inline.output,ZERO,store);
      require(p.edit().putString("pending"+id,code(hash(raw))).putLong("until"+id,System.currentTimeMillis()+WINDOW).commit());
      try{send(c,master,to,sub,thread,raw);}
      catch(Exception unsent){p.edit().remove("pending"+id).remove("until"+id).commit();throw unsent;}
      SecurityEvent.broadcastSecurityUpdateEvent(c,thread);
      say(c,"FrostOpus invitation queued. Wait for the signed response.");
      return;
    }
    require(!p.contains("seen"+code(in.digest)));
    byte[] known=store.loadPeerPqIdentity(number);
    require(known==null||MessageDigest.isEqual(known,in.pk));
    if(in.msg.isInitiate()){
      SessionRecord own=sessions.loadSession(address);
      if(own.getSessionState().hasPendingKeyExchange()){
        // Both people sent an invitation. Both phones compare the same two digests, so exactly one gives way.
        boolean fresh=System.currentTimeMillis()-(p.getLong("until"+id,0)-WINDOW)<CROSSING;
        if(fresh&&p.getString("pending"+id,"").compareTo(code(in.digest))<0)throw new CrossedException();
        own.archiveCurrentState();
        sessions.storeSession(address,own);
      }
    }else{
      require(p.getLong("until"+id,0)>=System.currentTimeMillis() &&
          code(in.prior).equals(p.getString("pending"+id,"")));
    }
    inline.input=in.blob;
    final KeyExchangeMessage response;
    try {
      response=builder.process(in.msg);
    } catch (StaleKeyExchangeException stale) {
      // The library's stale exchange is not an Exception on this version.
      // Reject it before accepting or recording a new exchange.
      throw new IOException("Stale FrostOpus exchange");
    }
    require(SilencePqStore.isQuantumResistant(c,sub,number));
    require(p.edit().putLong("seen"+code(in.digest),in.created).remove("pending"+id).remove("until"+id).commit());
    if(in.msg.isInitiate()){
      require(response!=null&&response.isResponse());
      send(c,master,to,sub,thread,build(response,inline.output,in.digest,store));
    }
    SecurityEvent.broadcastSecurityUpdateEvent(c,thread);
    say(c,"FrostOpus processed. Compare identity codes with your contact.");
  }
  /** Ends the session here at once and tells the other phone with a signed .destroy Wave. */
  public static void destroy(Context ctx,MasterSecret master,Recipients to,int sub){
    final Context c=ctx.getApplicationContext();
    new Thread(()->{
      try{
        String number=to.getPrimaryRecipient().getNumber();
        SilencePqStore store=new SilencePqStore(c,master,sub);
        byte[] peer=store.loadPeerPqIdentity(number), id=SessionClock.sessionId(c,sub,number);
        if(peer==null||id==null){say(c,"This session is too old for a .destroy Wave. Use End session instead.");return;}
        long thread=DatabaseFactory.getThreadDatabase(c).getThreadIdFor(to);
        byte[] seed=store.loadOwnPqIdentitySeed(),wave;
        try{wave=DestroyWave.create(seed,peer,id,System.currentTimeMillis());}finally{Arrays.fill(seed,(byte)0);}
        send(c,master,to,sub,thread,wave);
        end(c,master,number,sub,thread);
        say(c,"Secure session destroyed on this phone. The Wave is on its way.");
      }catch(Exception e){say(c,"The .destroy Wave couldn’t be made. The session is unchanged.");}
    },"FrostDestroy").start();
  }
  private static void end(Context c,MasterSecret master,String number,int sub,long thread){
    synchronized(org.whispersystems.libsignal.SessionCipher.SESSION_LOCK){
      new SilenceSessionStore(c,master,sub).deleteAllSessions(number);
      SessionClock.ended(c,sub,number);
    }
    SecurityEvent.broadcastSecurityUpdateEvent(c,thread);
  }
  private static void receiveDestroy(Context c,MasterSecret master,long thread,int sub,byte[] wave)throws Exception{
    Recipients from=DatabaseFactory.getThreadDatabase(c).getRecipientsForThreadId(thread);
    require(from!=null&&from.isSingleRecipient()&&!from.isGroupRecipient());
    String number=from.getPrimaryRecipient().getNumber();
    SilencePqStore store=new SilencePqStore(c,master,sub);
    byte[] seed=store.loadOwnPqIdentitySeed(),own;
    try{own=FrostedPqIdentity.publicKey(seed);}finally{Arrays.fill(seed,(byte)0);}
    require(SessionClock.isCurrent(c,sub,number,DestroyWave.open(wave,store.loadPeerPqIdentity(number),own)));
    end(c,master,number,sub,thread);
    say(c,"Your contact ended the secure session.");
  }
  /** Texts have set up encryption, so FrostOpus requests made before now no longer count. */
  public static void forget(Context c,long thread,int sub){
    String id=thread+"_"+sub;
    prefs(c).edit().putLong("since"+id,System.currentTimeMillis())
        .remove("pending"+id).remove("until"+id).remove("received"+thread).commit();
  }
  public static boolean waiting(Context c,long thread,int sub){
    return prefs(c).getLong("until"+thread+"_"+sub,0)>System.currentTimeMillis();
  }
  public static void receive(Context c,MasterSecret master,long thread,int sub,byte[] audio){
    if(audio==null||audio.length<39000||audio.length>61000||audio[0]!='O')return;
    try{
      byte[] raw=codec(c).unwrap(audio);
      if(DestroyWave.is(raw)){receiveDestroy(c,master,thread,sub,raw);return;}
      Packet packet=new Packet(raw);
      SharedPreferences p=prefs(c);
      if(p.contains("seen"+code(packet.digest))||packet.created<p.getLong("since"+thread+"_"+sub,0))return;
      SharedPreferences.Editor e=p.edit();
      for(Map.Entry<String,?> item:p.getAll().entrySet())
        if(item.getKey().startsWith("seen") && item.getValue() instanceof Long &&
            (Long)item.getValue()<System.currentTimeMillis()-2*WINDOW)e.remove(item.getKey());
      e.putString("received"+thread,code(raw)).putInt("sim"+thread,sub).commit();
      SecurityEvent.broadcastSecurityUpdateEvent(c,thread);
    }catch(Exception ignored){/* Ordinary or transformed audio never changes session state. */}
  }
  public static boolean available(Context c,long thread){return prefs(c).contains("received"+thread);}
  public static void review(android.app.Activity a,MasterSecret master,Recipients to,long thread){
    final Context c=a.getApplicationContext();
    final String value=prefs(c).getString("received"+thread,null);
    if(value==null)return;
    final int sub=prefs(c).getInt("sim"+thread,-1);
    new Thread(()->{
      try{
        Packet packet=new Packet(android.util.Base64.decode(value,android.util.Base64.NO_WRAP));
        final String identity=FrostedPqIdentity.fotrId(packet.msg.getIdentityKey().serialize(),packet.pk);
        a.runOnUiThread(()->{
          if(a.isFinishing()||a.isDestroyed())return;
          new android.support.v7.app.AlertDialog.Builder(a).setTitle("FrostOpus · "+to.getPrimaryRecipient().getNumber())
            .setMessage("Compare this ID through another trusted channel before accepting.\n\n"+identity+
              (packet.msg.isInitiate()?"\n\nAccepting sends a four-second MMS reply. Carrier charges may apply.":"\n\nThis is a reply to a pending invitation."))
            .setNegativeButton("Dismiss",(d,w)->prefs(c).edit().remove("received"+thread).apply())
            .setPositiveButton(packet.msg.isInitiate()?"Accept and reply":"Verify reply",(d,w)->new Thread(()->{
              try{
                require(value.equals(prefs(c).getString("received"+thread,null)));
                require(DatabaseFactory.getThreadDatabase(c).getThreadIdFor(to)==thread);
                exchange(c,master,to,sub,thread,new Packet(android.util.Base64.decode(value,android.util.Base64.NO_WRAP)));
                prefs(c).edit().remove("received"+thread).apply();
              }catch(CrossedException e){
                prefs(c).edit().remove("received"+thread).apply();
                say(c,"You both sent an invitation. Ask them to accept yours.");
              }catch(Exception e){say(c,"Exchange failed. Check the contact, identity and invitation expiry.");}
            },"FrostOpusAccept").start()).show();
        });
      }catch(Exception e){prefs(c).edit().remove("received"+thread).apply();say(c,"Invalid or expired FrostOpus invitation.");}
    },"FrostOpusReview").start();
  }
}
