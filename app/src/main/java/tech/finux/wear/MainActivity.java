package tech.finux.wear;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.speech.RecognizerIntent;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONObject;
import java.util.UUID;
import java.util.ArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;

public final class MainActivity extends Activity {
    private static final int BG=0xff081116, CARD=0xff15252d, WHITE=0xfff0faf9, MUTE=0xff9eb5ba, CYAN=0xff68e5dd, INK=0xff082725, GOLD=0xffffcf83;
    private static final int VOICE=7;
    private final String[] projects={"Frost.it","FrostQore","FrostWAIV","LAMWAIV","FINP","Other"};
    private final String[] modes={"Build","Review","Debug","Explain"};
    private final String[] ais={"auto","claude","gpt","grok","gemini","muse","team"};
    private int projectIndex=0, modeIndex=0, aiIndex=0;
    private LinearLayout content;
    private ScrollView scroll;
    private SafeVault vault;
    private String secret=null, code=null, draft="", lastAnswer="", requestId=null, pendingPrompt=null, pendingAi=null;
    private boolean paired=false, busy=false, storeOk=true;
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private TextView status, answerText;
    private EditText input;
    private Button sendButton;
    private boolean alive=true;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(BG);getWindow().setNavigationBarColor(BG);
        vault=new SafeVault(this);
        try{
            secret=vault.get("secret");code=vault.get("code");
            paired="true".equals(vault.get("paired"))&&secret!=null;
            draft=value(vault.get("draft"));lastAnswer=value(vault.get("answer"));
            String pending=vault.get("pending");
            if(pending!=null){JSONObject saved=new JSONObject(pending);requestId=saved.getString("id");pendingPrompt=saved.getString("prompt");pendingAi=saved.getString("ai");}
        }catch(Exception e){storeOk=false;paired=false;}
        home();
    }
    private static String value(String s){return s==null?"":s;}
    private int dp(float n){return Math.round(n*getResources().getDisplayMetrics().density);}
    private void save(String k,String v){try{vault.put(k,v);}catch(Exception e){storeOk=false;status("Local encrypted storage unavailable.");}}
    private void status(String s){if(status!=null)status.setText(s);}
    private GradientDrawable pill(int color,int stroke){GradientDrawable b=new GradientDrawable();b.setColor(color);b.setCornerRadius(dp(22));if(stroke!=0)b.setStroke(dp(1),stroke);return b;}
    private TextView text(String value,int sp,int color,boolean bold){
        TextView t=new TextView(this);t.setText(value);t.setTextColor(color);t.setTextSize(sp);t.setGravity(Gravity.CENTER);
        if(bold)t.setTypeface(Typeface.create("sans-serif-medium",Typeface.NORMAL));return t;
    }
    private void add(View v,int height,int gap){LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,height<0?height:dp(height));p.bottomMargin=dp(gap);content.addView(v,p);}
    private Button button(String value, boolean primary, Runnable run){
        Button b=new Button(this);b.setAllCaps(false);b.setText(value);b.setTextSize(15);b.setTextColor(primary?INK:WHITE);
        b.setBackground(pill(primary?CYAN:CARD,primary?0:0xff2d4650));b.setPadding(dp(12),0,dp(12),0);b.setMinHeight(dp(46));b.setOnClickListener(v->{if(!busy)run.run();});add(b,48,8);return b;
    }
    private void page(String title,String subtitle){
        status=null;answerText=null;sendButton=null;input=null;
        scroll=new ScrollView(this);scroll.setFillViewport(true);scroll.setBackgroundColor(BG);scroll.setClipToPadding(false);
        content=new LinearLayout(this);content.setOrientation(LinearLayout.VERTICAL);content.setGravity(Gravity.CENTER_HORIZONTAL);
        boolean round=getResources().getConfiguration().isScreenRound();int pad=dp(round?23:14);
        content.setPadding(pad,dp(round?25:14),pad,dp(round?30:14));
        scroll.addView(content,new ScrollView.LayoutParams(-1,-2));setContentView(scroll);
        add(text("❄   COOKAIR",11,CYAN,true),-2,4);add(text(title,22,WHITE,true),-2,5);
        if(!subtitle.isEmpty())add(text(subtitle,12,MUTE,false),-2,13);
        status=text("",12,GOLD,false);add(status,-2,6);
    }
    private void home(){
        page("Code from your wrist",paired?"Frost.it pairing saved":"Frost.it · offline drafts");
        if(!storeOk)status("Secure storage unavailable. Reinstall or clear data before pairing.");
        button("Voice coding prompt",true,this::voice);
        button("Type / edit prompt",false,this::compose);
        if(!lastAnswer.isEmpty())button("Last answer",false,this::result);
        button(paired?"Connection settings":"Pair with Frost.it",false,this::pairPage);
        if(paired)button("Recent Finux answers",false,this::recent);
        if(pendingPrompt!=null)button("Review unsent / retry",false,this::pendingPage);
        add(text("No code is committed or deployed from the watch.",11,MUTE,false),-2,8);
    }
    private void voice(){
        try{
            Intent i=new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            i.putExtra(RecognizerIntent.EXTRA_PROMPT,"Describe your coding task");
            i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS,1);
            startActivityForResult(i,VOICE);
        }catch(ActivityNotFoundException e){compose();status("Voice entry unavailable. Use the keyboard.");}
    }
    @Override protected void onActivityResult(int code,int result,Intent data){
        super.onActivityResult(code,result,data);
        if(code==VOICE&&result==RESULT_OK&&data!=null){
            ArrayList<String> voices=data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if(voices!=null&&!voices.isEmpty()){draft=voices.get(0);save("draft",draft);compose();}
        }
    }
    private void compose(){
        page("Coding prompt","Review the exact text before sending");
        input=new EditText(this);input.setTextColor(WHITE);input.setHintTextColor(MUTE);input.setTextSize(15);
        input.setGravity(Gravity.TOP|Gravity.START);input.setInputType(android.text.InputType.TYPE_CLASS_TEXT|android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE|android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        input.setMinLines(3);input.setMaxLines(8);input.setBackground(pill(CARD,0xff2d4650));input.setPadding(dp(10),dp(10),dp(10),dp(10));
        input.setHint("e.g. Review the Rust consensus tests");input.setText(draft);add(input,-2,9);
        input.addTextChangedListener(new TextWatcher(){public void beforeTextChanged(CharSequence s,int st,int n,int a){}public void onTextChanged(CharSequence s,int st,int b,int c){draft=s.toString();}public void afterTextChanged(Editable e){}});
        Button project=button("Project: "+projects[projectIndex],false,()->{draft=input.getText().toString();choose("Project",projects,projectIndex,i->{projectIndex=i;compose();});});
        button("Mode: "+modes[modeIndex],false,()->{draft=input.getText().toString();choose("Mode",modes,modeIndex,i->{modeIndex=i;compose();});});
        button("AI: "+ais[aiIndex],false,()->{draft=input.getText().toString();choose("AI",ais,aiIndex,i->{aiIndex=i;compose();});});
        button("Save draft",false,()->{draft=input.getText().toString();save("draft",draft);if(storeOk)status("Draft saved on watch.");});
        sendButton=button("Review before send",true,()->{
            draft=input.getText().toString().trim();save("draft",draft);
            if(draft.isEmpty()||draft.length()>4000){status("Enter 1–4,000 characters.");return;}
            if(!paired){status("Pair first. Your draft stays on this watch.");pairPage();return;}
            if(pendingPrompt!=null){status("Finish the pending prompt first.");pendingPage();return;}
            String prompt="Project: "+projects[projectIndex]+"\nMode: "+modes[modeIndex]+"\n\n"+draft+"\n\nProvide a concise engineering answer or a reviewable code proposal. Do not claim execution, merging, or deployment.";
            new AlertDialog.Builder(this).setTitle("Send to Frost.it?")
                    .setMessage(projects[projectIndex]+" · "+modes[modeIndex]+" · "+ais[aiIndex]+"\n\n"+draft+"\n\nUses your existing Frost.it model access and limits.")
                    .setNegativeButton("Cancel",null).setPositiveButton("Send",(d,i)->{
                        requestId=UUID.randomUUID().toString();pendingPrompt=prompt;pendingAi=ais[aiIndex];
                        persistPending();if(storeOk)submit();
                    }).show();
        });
        button("Back",false,()->{draft=input.getText().toString();save("draft",draft);home();});
    }
    interface Pick{void selected(int i);}
    private void choose(String title,String[] values,int selected,Pick pick){
        new AlertDialog.Builder(this).setTitle(title).setSingleChoiceItems(values,selected,(d,i)->{d.dismiss();pick.selected(i);}).setNegativeButton("Cancel",null).show();
    }
    private void persistPending(){
        try {save("pending",requestId==null?null:new JSONObject().put("id",requestId).put("prompt",pendingPrompt).put("ai",pendingAi).toString());}
        catch(Exception e){storeOk=false;status("Could not persist pending request.");}
    }
    private void clearPending(){requestId=null;pendingPrompt=null;pendingAi=null;persistPending();}
    private void pendingPage(){
        page("Pending request","Only retry the same request ID");
        add(text(value(pendingPrompt),14,WHITE,false),-2,12);
        if(paired&&requestId!=null)button("Retry same request",true,this::submit);
        else button("Pair first",true,this::pairPage);
        button("Discard local pending",false,()->new AlertDialog.Builder(this).setTitle("Discard local pending?")
                .setMessage("This does not cancel a request already received by Frost.it.")
                .setNegativeButton("Keep",null).setPositiveButton("Discard",(d,i)->{clearPending();home();}).show());
        button("Back",false,this::home);
    }
    private void submit(){
        if(!paired||requestId==null||pendingPrompt==null||!storeOk)return;
        String id=requestId;String prompt=pendingPrompt;String ai=value(pendingAi);String bearer=secret;
        page("Frost.it working","Waiting for an engineering answer");busy=true;status("Sending approved prompt…");
        worker.execute(()->{
            try{
                JSONObject payload=new JSONObject().put("requestId",id).put("question",prompt).put("ai",ai);
                JSONObject response=FinuxClient.request("ask",payload,bearer);
                String answer=response.optString("answer","");
                if(answer.isEmpty())throw new Exception("No answer returned.");
                onUi(()->{busy=false;lastAnswer=answer;save("answer",answer);clearPending();draft="";save("draft",draft);result();});
            }catch(Exception e){onUi(()->{busy=false;handleAuth(e);pendingPage();status(message(e));});}
        });
    }
    private void result(){
        page("Frost.it answer","Review a proposal · no deployment");
        answerText=text(lastAnswer,14,WHITE,false);answerText.setGravity(Gravity.START);answerText.setTextIsSelectable(true);add(answerText,-2,14);
        button("New prompt",true,this::compose);button("Home",false,this::home);
    }
    private void recent(){
        page("Finux history","Recent private coding answers");busy=true;status("Loading…");String bearer=secret;
        worker.execute(()->{
            try{
                JSONObject j=FinuxClient.request("recent",new JSONObject().put("limit",3),bearer);
                onUi(()->{busy=false;lastAnswer=j.optString("answer","No questions yet.");result();});
            }catch(Exception e){onUi(()->{busy=false;handleAuth(e);home();status(message(e));});}
        });
    }
    private void pairPage(){
        page(paired?"Watch pairing saved":"Pair with Frost.it","No sound key or API key on your watch");
        if(paired){
            button("Check connection",true,this::checkPair);
            button("Revoke this watch",false,()->new AlertDialog.Builder(this).setTitle("Revoke this watch?")
                    .setMessage("Removes the server's watch-only grant. Your Frost.it account and other logins stay intact.")
                    .setNegativeButton("Cancel",null).setPositiveButton("Revoke",(d,i)->revoke()).show());
        }else if(secret!=null&&code!=null){
            add(text(code,26,CYAN,true),-2,8);
            add(text("Sign in on your phone or computer and enter this code at\nfrozengpt.finux.tech/wear",12,WHITE,false),-2,13);
            button("I approved · connect",true,this::checkPair);
            button("New pairing code",false,()->new AlertDialog.Builder(this).setTitle("Replace code?")
                    .setMessage("Only continue if the previous code was not approved. Revoke old watches from Frost.it before replacing an approved code.")
                    .setNegativeButton("Cancel",null).setPositiveButton("New code",(d,i)->beginPair()).show());
        }else button("Generate pairing code",true,this::beginPair);
        button("Home",false,this::home);
    }
    private void beginPair(){
        if(!storeOk){status("Encrypted storage is unavailable.");return;}
        final String newSecret=FinuxClient.secret();busy=true;status("Requesting code…");
        worker.execute(()->{
            try{
                JSONObject response=FinuxClient.request("start",new JSONObject().put("deviceHash",FinuxClient.hash(newSecret)),null);
                String received=response.optString("code","");
                if(!received.matches("[A-Z2-9]{8}"))throw new Exception("Invalid pairing code from server.");
                onUi(()->{busy=false;secret=newSecret;code=received;paired=false;save("secret",secret);save("code",code);save("paired","false");pairPage();});
            }catch(Exception e){onUi(()->{busy=false;status(message(e));});}
        });
    }
    private void checkPair(){
        if(secret==null)return;busy=true;status("Checking pairing…");String bearer=secret;
        worker.execute(()->{
            try{
                JSONObject j=FinuxClient.request("status",new JSONObject(),bearer);
                onUi(()->{busy=false;paired="approved".equals(j.optString("status"));save("paired",Boolean.toString(paired));if(paired){code=null;save("code",null);home();status("Paired with Frost.it.");}else{pairPage();status("Waiting for approval on Frost.it.");}});
            }catch(Exception e){onUi(()->{busy=false;handleAuth(e);pairPage();status(message(e));});}
        });
    }
    private void revoke(){
        busy=true;status("Revoking…");String bearer=secret;
        worker.execute(()->{
            try{FinuxClient.request("revoke",new JSONObject(),bearer);
                onUi(()->{busy=false;wipePair();home();status("Watch revoked.");});
            }catch(Exception e){onUi(()->{busy=false;if(e instanceof FinuxClient.ApiException&&((FinuxClient.ApiException)e).status==401){wipePair();home();status("Grant already expired or revoked.");}else status(message(e));});}
        });
    }
    private void wipePair(){secret=null;code=null;paired=false;save("secret",null);save("code",null);save("paired",null);}
    private void handleAuth(Exception e){if(e instanceof FinuxClient.ApiException&&((FinuxClient.ApiException)e).status==401)wipePair();}
    private static String message(Exception e){if(e instanceof FinuxClient.ApiException)return e.getMessage();return "Connection failed. Check Wi-Fi or LTE and retry.";}
    private void onUi(Runnable r){runOnUiThread(()->{if(alive&&!isFinishing())r.run();});}
    @Override protected void onPause(){super.onPause();if(input!=null){draft=input.getText().toString();save("draft",draft);}}
    @Override public void onBackPressed(){if(!busy)home();}
    @Override protected void onDestroy(){alive=false;worker.shutdownNow();super.onDestroy();}
}
