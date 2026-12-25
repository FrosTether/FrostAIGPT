import org.smssecure.smssecure.crypto.FrostOpus;
import java.nio.file.*;
import java.util.*;
public class RoundTrip {
 public static void main(String[] args)throws Exception{
  FrostOpus codec=new FrostOpus(Files.readAllBytes(Paths.get("assets/frostopus/carrier.opus")),Files.readAllBytes(Paths.get("assets/frostopus/carrier.wav")));
  for(int n:new int[]{1,254,255,8200,13501,20000}){
    byte[] a=new byte[n];new Random(57+n).nextBytes(a);
    byte[] b=codec.wrap(a);if(!Arrays.equals(a,codec.unwrap(b)))throw new AssertionError();
    if(n==13501) Files.write(Paths.get(args[0]),b);
    for(int i:new int[]{0,73,150,35400,b.length-1}){
     b[i]^=1;
     try{codec.unwrap(b);throw new AssertionError();}catch(IllegalArgumentException good){}
     b[i]^=1;
    }
  }
  System.out.println("Six round trips and 30 corruption rejections passed");
 }
}
