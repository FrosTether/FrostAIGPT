#!/usr/bin/env python3
"""Exercise the real Android name/password/file-picker workflow on an isolated CI emulator."""
import os, subprocess, time, re, xml.etree.ElementTree as ET
P='tech.finux.frosted.sms'
def adb(*args):
    return subprocess.check_output(['adb',*args],text=True,stderr=subprocess.STDOUT)
def nodes():
    try:
        adb('shell','uiautomator','dump','/sdcard/frosted-alias-window.xml')
        return list(ET.fromstring(adb('shell','cat','/sdcard/frosted-alias-window.xml')).iter('node'))
    except (subprocess.CalledProcessError,ET.ParseError):
        return []
def text(n):
    return n.get('text','').casefold()
def click(n):
    b=list(map(int,re.findall(r'\d+',n.get('bounds',''))))
    if len(b)!=4: raise RuntimeError('Missing bounds')
    adb('shell','input','tap',str((b[0]+b[2])//2),str((b[1]+b[3])//2))
SHOTS='/tmp/frozen-shots'
os.makedirs(SHOTS,exist_ok=True)
def shot(name):
    time.sleep(1)
    with open(SHOTS+'/'+name+'.png','wb') as f:f.write(subprocess.check_output(['adb','exec-out','screencap','-p']))
def scroll(ns,down):
    """Our own screens can be taller than this small emulator."""
    n=next((n for n in ns if n.get('package')==P and n.get('scrollable')=='true'),None)
    if n is None:return
    l,t,r,b=map(int,re.findall(r'\d+',n.get('bounds','')))
    x,high,low=(l+r)//2,t+(b-t)//5,b-(b-t)//5
    adb('shell','input','swipe',str(x),str(low if down else high),str(x),str(high if down else low),'400')
def wait_for(predicate,desc,seconds=80,handle=None):
    end=time.monotonic()+seconds
    tries=0
    while time.monotonic()<end:
        ns=nodes()
        result=next((n for n in ns if predicate(n)),None)
        if result is not None:return result
        if handle:handle(ns)
        tries+=1
        if tries%3==0:scroll(ns,tries//12%2==0)
        time.sleep(.5)
    print('Failed screen:',[(n.get('package'),n.get('resource-id'),n.get('text')) for n in nodes() if n.get('text') and n.get('password')!='true'])
    raise RuntimeError(desc)
def is_text(s,pkg=P):return lambda n:text(n)==s.casefold() and (pkg is None or n.get('package')==pkg)
def dismiss_known(ns):
    for n in ns:
        t=text(n)
        rid=n.get('resource-id','')
        pkg=n.get('package','')
        if (pkg==P and t in ['later','continue']) or ('permissioncontroller' in pkg and rid.endswith((':id/permission_allow_button',':id/permission_allow_foreground_only_button'))) or (pkg==P and rid.endswith(':id/button1') and t in ['ok','continue','allow']):
            click(n);return
def type_text(n,value):
    click(n)
    adb('shell','input','text',value)
def fields():
    wait_for(lambda n:n.get('class')=='android.widget.EditText','No edit fields')
    return [n for n in nodes() if n.get('class')=='android.widget.EditText' and n.get('package')==P]
def assert_sms_denied():
    state=adb('shell','dumpsys','package',P)
    for perm in ['READ_SMS','RECEIVE_SMS','SEND_SMS','RECEIVE_MMS','READ_PHONE_STATE']:
        if re.search(r'android.permission.'+perm+r': granted=true', state):
            raise RuntimeError('Unexpected sensitive permission grant: '+perm)
assert_sms_denied()
# Enter ordinary Welcome with no SMS, phone or contacts runtime permissions.
click(wait_for(is_text('continue'),'Welcome Continue'))
click(wait_for(is_text('Chat'),'Chat tab did not appear without SMS',handle=dismiss_known))
# The first screen is for texting. Identity files wait behind one button.
wait_for(is_text('Text someone'),'Chat does not start with texting')
if any('wav' in text(n) or 'sign-in' in text(n) or 'xmpp' in text(n) for n in nodes()):raise RuntimeError('Chat opens on a wallet or account screen')
assert_sms_denied()
# Phone must show the optional role step, not force a permission prompt.
click(wait_for(is_text('Phone'),'Phone tab'))
wait_for(is_text('Choose Frozen Messenger as default SMS app'),'Default role must precede SMS permissions')
assert_sms_denied()
click(wait_for(is_text('Continue to Chat without SMS'),'Continue without carrier SMS'))
wait_for(is_text('Text someone'),'Continue did not open Chat')
# Back must lead away from the SMS setup screen, never to it.
click(wait_for(is_text('Phone'),'Phone tab'))
wait_for(is_text('Choose Frozen Messenger as default SMS app'),'Phone setup did not reopen')
adb('shell','input','keyevent','4')
wait_for(is_text('Text someone'),'Back from Phone did not return to Chat')
click(wait_for(is_text('Meta'),'Meta tab'))
adb('shell','input','keyevent','4')
wait_for(is_text('Text someone'),'Back from Meta did not return to Chat')
def back_until(predicate,desc):
    for _ in range(4):
        if any(predicate(n) for n in nodes()): return
        adb('shell','input','keyevent','4')
        time.sleep(1.5)
    raise RuntimeError(desc)
def shown_id():
    n=wait_for(lambda n:text(n).startswith('fotr id fr-') and n.get('package')==P,'Identity screen shows no fOTR ID')
    return text(n)
click(wait_for(is_text('Identity and backup'),'Identity and backup missing'))
wait_for(is_text('Create Qoin.me / Frost.me WAV'),'Named WAV action missing')
adb('shell','input','keyevent','4')
click(wait_for(is_text('Identity and backup'),'Back did not close Identity and backup'))
click(wait_for(is_text('Link a Frost.me key or save a backup'),'Identity screen action missing'))
online_id=shown_id()
back_until(is_text('Create Qoin.me / Frost.me WAV'),'Did not return from the identity screen')
wait_for(is_text('Restore identity from another phone’s WAV'),'Restore action missing')
click(wait_for(is_text('Create Qoin.me / Frost.me WAV'),'Named WAV action missing'))
def fill(index,value):
    fs=fields()
    if len(fs)!=3:raise RuntimeError('Expected name and two password fields; got '+str(len(fs)))
    type_text(fs[index],value)
    # Reacquire fresh bounds after the IME resizes the dialog.
    adb('shell','input','keyevent','4')
    wait_for(is_text('MAKE SOUND KEY'),'Create dialog closed unexpectedly')
fill(0,'ci-alias')
fill(1,'fixturepassword2026')
fill(2,'fixturepassword2026')
click(wait_for(is_text('Make sound key'),'Create WAV button'))
# Android DocumentsUI picker, choose default local storage and save. The filename is proposed by app.
save=wait_for(lambda n:text(n)=='save' and 'documentsui' in n.get('package',''),'Android file-save picker missing',seconds=90)
click(save)
# File may land in Downloads or Documents; both paths are isolated disposable storage.
end=time.monotonic()+70
path=''
while time.monotonic()<end:
    paths=adb('shell','find /sdcard/Download /sdcard/Documents -name ci-alias.frost.me.wav 2>/dev/null || true').strip().splitlines()
    path=next((x for x in paths if x.startswith('/sdcard/') and x.endswith('ci-alias.frost.me.wav')),'')
    if path and adb('shell','stat','-c','%s',path).strip().isdigit() and int(adb('shell','stat','-c','%s',path).strip())>44:break
    time.sleep(1)
if not path:raise RuntimeError('Expected named encrypted WAV not created in local storage.')
# Pull only a disposable fixture and check actual RIFF bytes.
subprocess.run(['adb','pull',path,'/tmp/frosted-alias-ci.wav'],check=True)
with open('/tmp/frosted-alias-ci.wav','rb') as f:
    if f.read(4)!=b'RIFF':raise RuntimeError('Saved backup is not WAV')
# Open through app's real Android Documents UI. The most recently saved file should be visible.
click(wait_for(is_text('Open private WAV (device or Drive)'),'Unlock action missing'))
click(wait_for(lambda n:text(n)=='ci-alias.frost.me.wav' and 'documentsui' in n.get('package',''),'Saved document not visible in picker',seconds=70))
fs=fields()
if len(fs)!=1:raise RuntimeError('Expected one password field')
type_text(fs[0],'fixturepassword2026')
adb('shell','input','keyevent','4')
click(wait_for(is_text('Unlock'),'Confirm unlock'))
wait_for(lambda n:'ci-alias.qoin.me' in text(n) and 'ci-alias.frost.me' in text(n) and 'ci-alias.frostchain' in text(n) and 'no receive address yet' in text(n),'Alias not restored from WAV',seconds=90)
assert_sms_denied()
print('Actual Android cold start with SMS denied -> create -> save -> reopen both aliases passed; Phone role remains optional.')
def encrypted_audio():
    """Swap an address with ourselves, then send and open a message, recompressed to AAC both ways."""
    cache='/sdcard/Android/data/'+P+'/cache/'
    def share_and_pick(name):
        # The share sheet appearing means the file is complete.
        wait_for(lambda n:n.get('package') not in (P,None) and ('chooser' in n.get('resource-id','') or 'intentresolver' in n.get('package','') or n.get('package')=='android'),'Share sheet missing',seconds=120)
        subprocess.run(['adb','pull',cache+name+'.wav','/tmp/'+name+'.wav'],check=True)
        subprocess.run(['ffmpeg','-v','error','-y','-i','/tmp/'+name+'.wav','-c:a','aac','-b:a','48k','/tmp/'+name+'.m4a'],check=True)
        subprocess.run(['adb','push','/tmp/'+name+'.m4a','/sdcard/Download/'+name+'.m4a'],check=True)
        adb('shell','am','broadcast','-a','android.intent.action.MEDIA_SCANNER_SCAN_FILE','-d','file:///sdcard/Download/'+name+'.m4a')
        adb('shell','input','keyevent','4')
        click(wait_for(is_text('Open audio from Messenger'),'Open audio action missing'))
        click(wait_for(lambda n:text(n)==name+'.m4a' and 'documentsui' in n.get('package',''),'Recompressed audio not visible in picker',seconds=70))
    click(wait_for(is_text('Meta'),'Meta tab'))
    click(wait_for(is_text('Share my audio address'),'Share address action missing'))
    share_and_pick('frosted-address')
    wait_for(lambda n:online_id.casefold() in text(n),'Address with our own fOTR ID not read from AAC',seconds=120)
    type_text(fields()[0],'ci-friend')
    adb('shell','input','keyevent','4')
    click(wait_for(is_text('It matches, save'),'Save contact button'))
    click(wait_for(is_text('Send encrypted audio'),'Send audio action missing'))
    click(wait_for(is_text('ci-friend'),'Contact not saved'))
    click(wait_for(is_text('Write a message'),'Message choice missing'))
    type_text(fields()[0],'sound-secret')
    adb('shell','input','keyevent','4')
    click(wait_for(is_text('Make audio'),'Make audio button'))
    share_and_pick('frosted-audio')
    wait_for(is_text('From ci-friend'),'Sender not verified',seconds=120)
    wait_for(lambda n:'sound-secret' in text(n),'Message not decrypted from AAC')
    state=adb('shell','dumpsys','package',P)
    if re.search(r'android.permission.RECORD_AUDIO: granted=true',state):raise RuntimeError('Microphone granted without recording')
    print('Encrypted audio: address and message both survived AAC and opened on Android.')
encrypted_audio()
click(wait_for(is_text('Close'),'Message did not close'))
click(wait_for(is_text('Chat'),'Chat tab'))
# Chat opens straight to local controls: no account, no server sign-in.
wait_for(is_text('Share my FrostOpus key'),'FrostOpus public export missing')
wait_for(is_text('Import FrostOpus key'),'FrostOpus import missing')
if any('sign-in' in text(n) or 'xmpp' in text(n) for n in nodes()):raise RuntimeError('Chat still asks for an account')
click(wait_for(is_text('Phone'),'Switch to optional phone'))
wait_for(is_text('Choose Frozen Messenger as default SMS app'),'Phone setup missing after unlock')
click(wait_for(is_text('Chat'),'Chat tab'))
wait_for(is_text('Share my FrostOpus key'),'Chat did not reopen unlocked')
assert_sms_denied()
# Turning Phone on must keep the identity that the saved WAV holds, not make a new one.
adb('shell','cmd','role','add-role-holder','android.app.role.SMS',P)
for perm in ['READ_PHONE_STATE','RECEIVE_SMS','RECEIVE_MMS','READ_SMS','SEND_SMS','READ_CONTACTS','WRITE_CONTACTS']:
    adb('shell','pm','grant',P,'android.permission.'+perm)
click(wait_for(is_text('Phone'),'Phone tab',handle=dismiss_known))
click(wait_for(lambda n:n.get('content-desc','').casefold()=='more options' and n.get('package')==P,'Phone conversations did not open',handle=dismiss_known))
click(wait_for(is_text('Identity & fOTR sound key'),'Identity menu item missing'))
phone_id=shown_id()
if phone_id!=online_id:raise RuntimeError('Phone made a different identity from the backed-up one: '+online_id+' / '+phone_id)
crash=adb('logcat','-d','-s','AndroidRuntime:E')
if 'Process: '+P+',' in crash:raise RuntimeError('App crashed:\n'+crash[-3000:])
print('Phone turned on with the SMS role and kept the backed-up identity.')
# Screenshots are blocked unless the owner of the phone turns them on.
def secure():
    windows=re.split(r'\n  Window #',adb('shell','dumpsys','window','windows'))
    return [' SECURE' in w.replace('=SECURE','= SECURE') for w in windows if P+'/' in w.split('\n')[0]]
blocked=secure()
if not blocked or not all(blocked):raise RuntimeError('Screenshots are not blocked by default: '+str(blocked))
# Only this emulator's copy gets the setting off, to keep pictures of the design for review.
adb('shell','am','force-stop',P)
adb('shell','run-as '+P+" sh -c 'cd shared_prefs && sed -i -e /pref_screen_security/d -e s,\"</map>\",\"<boolean name=\\\"pref_screen_security\\\" value=\\\"false\\\" /></map>\", "+P+"_preferences.xml'")
adb('shell','monkey','-p',P,'-c','android.intent.category.LAUNCHER','1')
for tab,first in [('Chat','Text someone'),('Meta','Send encrypted audio')]:
    click(wait_for(is_text(tab),tab+' tab after restart',handle=dismiss_known))
    wait_for(is_text(first),tab+' screen after restart')
    shot(tab.lower())
click(wait_for(is_text('Phone'),'Phone tab'))
shot('phone')
