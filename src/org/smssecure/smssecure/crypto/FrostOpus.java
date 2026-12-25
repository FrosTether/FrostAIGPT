package org.smssecure.smssecure.crypto;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;

/**
 * FrostOpus v1. The shipped four-second carrier is constant. The lossless
 * extension of OpusTags holds a RIFF copy with an FQK1 chunk. No secrets.
 * Never infer identity from playback. Accept only canonical intact files.
 */
public final class FrostOpus {
  private final byte[] ogg,wav;
  private static final int HEAD=47, AUDIO=136;
  private static final int WAV=32044, PREFIX=8+4+9+4+1;
  public FrostOpus(byte[] ogg,byte[] wav) {
    if (ogg.length!=7556 || wav.length!=WAV) throw new IllegalArgumentException("Missing carrier");
    this.ogg=ogg;this.wav=wav;
  }
  private static ByteBuffer little(byte[] data){return ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);}
  private static int crc(byte[] b,int off,int end) {
    int c=0;
    for(int i=off;i<end;i++){
      c^=(b[i]&255)<<24;
      for(int j=0;j<8;j++) c=(c<<1)^((c<0)?0x04c11db7:0);
    }
    return c;
  }
  public byte[] wrap(byte[] packet) {
    if(packet.length<1||packet.length>20000) throw new IllegalArgumentException("Packet length");
    int size=WAV+8+packet.length+(packet.length&1), payload=PREFIX+size;
    int count=payload/255+1, end=HEAD+27+count+payload;
    byte[] result=new byte[end+ogg.length-AUDIO];
    ByteBuffer b=little(result);
    b.put(ogg,0,HEAD+22).putInt(0).put((byte)count);
    for(int i=1;i<count;i++) b.put((byte)255);
    b.put((byte)(payload%255));
    b.put(new byte[]{'O','p','u','s','T','a','g','s'}).putInt(9)
      .put(new byte[]{'F','r','o','s','t','e','d','/','1'}).putInt(0).put((byte)1);
    b.put(wav,0,4).putInt(size-8).put(wav,8,WAV-8);
    b.put(new byte[]{'F','Q','K','1'}).putInt(packet.length).put(packet);
    b.putInt(HEAD+22,crc(result,HEAD,end));
    b.position(end); b.put(ogg,AUDIO,ogg.length-AUDIO);
    return result;
  }
  public byte[] unwrap(byte[] file){
    if(file.length<39000||file.length>61000)throw new IllegalArgumentException("Invalid FrostOpus size");
    int offset=HEAD+27+(file[HEAD+26]&255)+PREFIX+WAV+8;
    int len=little(file).getInt(offset-4);
    if(len<=0||len>20000||offset+len>file.length)throw new IllegalArgumentException("Invalid payload");
    byte[] packet=Arrays.copyOfRange(file,offset,offset+len);
    if(!Arrays.equals(file,wrap(packet)))throw new IllegalArgumentException("Changed FrostOpus file");
    return packet;
  }
}
