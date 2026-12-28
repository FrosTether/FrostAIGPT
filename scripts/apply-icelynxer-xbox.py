#!/usr/bin/env python3
"""Add a read-only IceLynxer page to the existing UWP FrostLink source archive.
Never changes Deacon's Garage, saves, wallet, package name or signing identity.
Run on a disposable extracted source tree; exact sentinels fail closed.
"""
from pathlib import Path
import sys
import shutil
import xml.etree.ElementTree as ET

if len(sys.argv) != 3:
    raise SystemExit("usage: apply-icelynxer-xbox.py EXTRACTED_APP VISUAL_HTML")
root=Path(sys.argv[1])
visual=Path(sys.argv[2])
overlay=Path(__file__).resolve().parents[1]/"apps/icelynxer-xbox"
def once(s, old, new):
    if s.count(old)!=1: raise SystemExit("Xbox source drift; review exact overlay before building")
    return s.replace(old,new,1)
page=root/"MainPage.xaml"
s=page.read_text(encoding="utf-8")
s=once(s,'Verify FrostQoin Genesis" Click="OnVerifyGenesisClick"', 'Open IceLynxer" Click="OnOpenIceLynxerClick"')
s=once(s,'Run Compute Benchmark','Run CPU Benchmark')
s=once(s,'Isolated user-space compute benchmark, FrostQoin SPV genesis check, and local Deacon' + "'s Garage (.frostchain NIL). Zero retail GTA GPU memory access. Real payouts disabled.",'Local CPU benchmark, IceLynxer read-only observer, and local companion features. No local consensus verification or payouts.')
s=once(s,'        <StackPanel Grid.Row="0" Spacing="10" Margin="0,0,0,14">','        <StackPanel Grid.Row="0" Spacing="10" Margin="0,0,0,14">')
s=once(s,'            <Border Background="#101823"', '''            <StackPanel Orientation="Horizontal" Spacing="12">
                <TextBox x:Name="NodeEndpoint" Width="520" PlaceholderText="https://your-icelynx-endpoint or private LAN IP:port"/>
                <Button Content="Read node report" Click="OnReadNodeReportClick"/>
                <TextBlock Text="Xbox observer only · no production genesis" Foreground="#89b4c4" VerticalAlignment="Center"/>
            </StackPanel>
            <Border Background="#101823"''')
s=once(s,'Source="ms-appx-web:///Web/deacon.html"','Source="ms-appx-web:///Web/deacon.html" NavigationCompleted="OnWebNavigationCompleted"')
ET.fromstring(s)
page.write_text(s,encoding="utf-8")
cs=root/"MainPage.xaml.cs"
s=cs.read_text(encoding="utf-8")
s=once(s,'using System.Diagnostics;','using System.Diagnostics;\nusing System.Threading;')
s=once(s,'        private const string ExpectedFrostchainGenesis = "b8b1ec3fefb968349fcf3fdf0cf0735c6912428c477a8d32b0f37277d154cefc";',
'''        private bool iceActive;
        private string pendingReport;
        private CancellationTokenSource request;
        private static readonly Uri IcePage = new Uri("ms-appx-web:///Web/icelynxer.html");''')
start=s.index('        private void OnVerifyGenesisClick')
end=s.index('        private void OnOpenDeaconClick',start)
s=s[:start]+'''        private void OnOpenIceLynxerClick(object sender, RoutedEventArgs e)
        {
            iceActive = true;
            pendingReport = null;
            GarageWebView.Navigate(IcePage);
            StatusOutput.Text = "IceLynxer · Xbox observer. Enter an IceLynx endpoint to read its replay report.";
        }

        private async void OnReadNodeReportClick(object sender, RoutedEventArgs e)
        {
            if (request != null) request.Cancel();
            var current = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            request = current;
            if (!iceActive) OnOpenIceLynxerClick(sender,e);
            pendingReport = null;
            StatusOutput.Text = "Reading a bounded node report; no wallet data is transmitted.";
            try
            {
                Uri url = NodeObserver.Endpoint(NodeEndpoint.Text);
                string report = await NodeObserver.FetchAsync(url,current.Token);
                if (request != current || !iceActive) return;
                pendingReport = report;
                StatusOutput.Text = "IceLynx server reported a replayed chain. Xbox is an observer, not a local consensus validator."
                    + (url.Scheme == "http" ? " LAN HTTP is not authenticated." : "");
                await ShowIceReport();
            }
            catch (Exception)
            {
                if (request != current || !iceActive) return;
                pendingReport = null;
                await ShowIceReport();
                StatusOutput.Text = "Observer report unavailable, invalid or wrong network. No local chain verification.";
            }
            finally
            {
                if (request == current) request = null;
                current.Dispose();
            }
        }

        private async void OnWebNavigationCompleted(WebView sender, WebViewNavigationCompletedEventArgs args)
        {
            if (args.IsSuccess && iceActive) await ShowIceReport();
        }

        private async System.Threading.Tasks.Task ShowIceReport()
        {
            if (!iceActive || GarageWebView.Source == null || GarageWebView.Source.AbsoluteUri != IcePage.AbsoluteUri) return;
            try
            {
                if (pendingReport == null) await GarageWebView.InvokeScriptAsync("icelynxerReportUnavailable", new string[0]);
                else
                {
                    string accepted = await GarageWebView.InvokeScriptAsync("icelynxerAcceptReport", new[] { pendingReport });
                    if (accepted != "ok") StatusOutput.Text = "Visual rejected report. Observer not verified.";
                }
            }
            catch (Exception) { StatusOutput.Text = "IceLynxer page is loading or rejected the observer report."; }
        }

''' + s[end:]
s=once(s,'            GarageWebView.Navigate(new Uri("ms-appx-web:///Web/deacon.html"));','            iceActive = false; pendingReport = null; if (request != null) request.Cancel();\n            GarageWebView.Navigate(new Uri("ms-appx-web:///Web/deacon.html"));')
cs.write_text(s,encoding="utf-8")
proj=root/"FrostLink.XboxUWP.csproj"
s=proj.read_text(encoding="utf-8")
s=once(s,'    <Compile Include="FrozenAIFileWatcher.cs" />','    <Compile Include="FrozenAIFileWatcher.cs" />\n    <Compile Include="NodeObserver.cs" />')
ET.fromstring(s);proj.write_text(s,encoding="utf-8")
shutil.copyfile(overlay/"NodeObserver.cs",root/"NodeObserver.cs")
shutil.copyfile(visual,root/"Web/icelynxer.html")
print("IceLynxer overlay applied; existing package and other archive content preserved.")
