import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.regex.*;
import org.smssecure.smssecure.crypto.FrostchainAddress;
import org.smssecure.smssecure.crypto.FrostedPqIdentity;

/** Holds the app to the same address vectors as the website: server/frostchain-names/address-vectors.json. */
public class AddressTest {
  static byte[] unhex(String s) { byte[] b=new byte[s.length()/2]; for(int i=0;i<b.length;i++) b[i]=(byte)Integer.parseInt(s.substring(2*i,2*i+2),16); return b; }
  static void check(boolean ok, String what) { if(!ok) throw new AssertionError(what); }
  public static void main(String[] args) throws Exception {
    String json=new String(Files.readAllBytes(Paths.get(args[0])),StandardCharsets.UTF_8);
    Matcher m=Pattern.compile("\"curveKey\": \"(\\w+)\",\\s*\"identitySeed\": \"(\\w+)\"[^}]*\"fotrId\": \"([\\w-]+)\",\\s*\"address\": \"(\\w+)\"").matcher(json);
    Matcher w=Pattern.compile("\"wownero\": \"(\\w+)\"").matcher(json);
    check(w.find(),"no Wownero vector");
    byte[] lastCurve=null; int seen=0;
    while(m.find()) {
      byte[] curve=unhex(m.group(1)), pq=FrostedPqIdentity.publicKey(unhex(m.group(2)));
      String address=m.group(4);
      check(FrostedPqIdentity.fotrId(curve,pq).equals(m.group(3)),"fOTR ID");
      check(FrostchainAddress.belongsTo(address,curve,pq),"own address refused");
      if(lastCurve!=null) check(!FrostchainAddress.belongsTo(address,lastCurve,pq),"someone else's address accepted");
      for(int at : new int[]{0,5,40,96}) {
        char other=address.charAt(at)=='2'?'3':'2';
        check(!FrostchainAddress.belongsTo(address.substring(0,at)+other+address.substring(at+1),curve,pq),"changed address accepted");
      }
      check(!FrostchainAddress.belongsTo(w.group(1),curve,pq),"Wownero address accepted");
      check(!FrostchainAddress.belongsTo(null,curve,pq)&&!FrostchainAddress.belongsTo("",curve,pq),"empty address accepted");
      lastCurve=curve; seen++;
    }
    check(seen==2,"vectors not read");
    System.out.println("Frostchain addresses match the website's vectors.");
  }
}
