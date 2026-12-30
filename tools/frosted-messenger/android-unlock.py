#!/usr/bin/env python3
"""Set a passphrase, turn on unlocking with the phone's screen lock, and open the app both ways.

Runs after android-alias-ui.py on the same disposable emulator, with the app already set up.
"""
import re, subprocess, time, xml.etree.ElementTree as ET
P='tech.finux.frosted.sms'
PIN,PASSPHRASE='2468','correcthorsebattery'
def adb(*args):
    return subprocess.run(['adb',*args],text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,check=True).stdout
def nodes():
    try:
        adb('shell','uiautomator','dump','/sdcard/unlock.xml')
        return list(ET.fromstring(adb('shell','cat','/sdcard/unlock.xml')).iter('node'))
    except (subprocess.CalledProcessError,ET.ParseError):return []
def has_id(name):return lambda n:n.get('resource-id','').endswith(':id/'+name)
def says(words):return lambda n:words.casefold() in n.get('text','').casefold()
def click(n):
    b=list(map(int,re.findall(r'\d+',n.get('bounds',''))))
    adb('shell','input','tap',str((b[0]+b[2])//2),str((b[1]+b[3])//2));time.sleep(1.5)
def wait_for(predicate,desc,seconds=40):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        ns=nodes();n=next((x for x in ns if predicate(x)),None)
        if n is not None:return n
        time.sleep(.5)
    for n in nodes():
        if n.get('text') or n.get('resource-id'):print('  ',n.get('package'),n.get('resource-id'),repr(n.get('text')))
    print(adb('logcat','-d','-s','DeviceUnlock','AndroidRuntime:E')[-4000:])
    raise RuntimeError(desc)
def enter_pin():
    """Android's own question, which this app never sees the answer to."""
    wait_for(lambda n:n.get('package')=='com.android.settings' and n.get('class','').endswith('EditText') or has_id('lockPassword')(n),'Android did not ask for the screen lock')
    adb('shell','input','text',PIN);adb('shell','input','keyevent','66');time.sleep(3)
def sealed():
    return 'name="sealed"' in subprocess.run(['adb','shell','cat','/data/data/'+P+'/shared_prefs/frosted_device_unlock.xml'],text=True,capture_output=True).stdout
def privacy():
    adb('shell','am','start','-n',P+'/org.smssecure.smssecure.ApplicationPreferencesActivity')
    click(wait_for(lambda n:n.get('text','')=='Privacy','Privacy settings missing'))
def reopen_locked():
    adb('shell','am','force-stop',P)
    adb('shell','monkey','-p',P,'-c','android.intent.category.LAUNCHER','1')
    wait_for(has_id('passphrase_edit'),'The app did not ask for its passphrase')
def opened(how):
    end=time.monotonic()+30
    while time.monotonic()<end:
        ns=nodes()
        if any(n.get('package')==P for n in ns) and not any(has_id('passphrase_edit')(n) for n in ns):print('Opened with',how);return
        time.sleep(1)
    raise RuntimeError('Did not open with '+how)

adb('root');time.sleep(3);adb('wait-for-device')
adb('shell','locksettings','set-pin',PIN)
try:
    privacy()
    click(wait_for(says('Enable passphrase'),'Passphrase setting missing'))
    click(wait_for(has_id('new_passphrase'),'New passphrase box missing'));adb('shell','input','text',PASSPHRASE)
    click(wait_for(has_id('repeat_passphrase'),'Repeat box missing'));adb('shell','input','text',PASSPHRASE)
    adb('shell','input','keyevent','111');time.sleep(1)
    click(wait_for(has_id('ok_button'),'OK missing'));time.sleep(4)
    privacy()
    click(wait_for(says('Unlock with fingerprint'),'Unlock setting missing'))
    enter_pin()
    if not sealed():raise RuntimeError('Unlocking was not turned on')
    reopen_locked()
    adb('shell','input','keyevent','111');time.sleep(1)
    click(wait_for(has_id('device_unlock'),'No screen lock button on the passphrase screen'))
    enter_pin();opened('the screen lock')
    reopen_locked()
    click(wait_for(has_id('passphrase_edit'),'Passphrase box missing'));adb('shell','input','text',PASSPHRASE);adb('shell','input','keyevent','66')
    opened('the passphrase')
    # Taking the screen lock off must leave only the passphrase.
    adb('shell','locksettings','clear','--old',PIN)
    reopen_locked()
    if any(has_id('device_unlock')(n) for n in nodes()):raise RuntimeError('Still offers the screen lock after it was taken off')
    if 'Process: '+P in adb('logcat','-d','-s','AndroidRuntime:E'):raise RuntimeError('App crashed')
    print('Screen lock and passphrase both open the app; without a screen lock only the passphrase does.')
finally:
    subprocess.run(['adb','shell','locksettings','clear','--old',PIN],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
