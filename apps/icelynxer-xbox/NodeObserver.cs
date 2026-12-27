using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Windows.Data.Json;

namespace FrostLink.XboxUWP
{
    // Xbox is an observer client of the independently replaying IceLynx server.
    // It is NOT an implementation of RandomX, PQ consensus or a chain node.
    internal static class NodeObserver
    {
        internal const string Rehearsal = "51f0fe8daeb58d7b664a95bb287f79a7e9476bb2d11a80ac19f491773a4809ed";
        internal const string Candidate = "909ad77603c2b2c42be20b092522b460be27abfc87fd05c691b16d9e023481ff";
        private const int MaxBytes = 2 * 1024 * 1024;

        private static bool IsLocalLiteral(string host)
        {
            IPAddress ip;
            if (!IPAddress.TryParse(host, out ip)) return false;
            if (IPAddress.IsLoopback(ip)) return true;
            byte[] b = ip.GetAddressBytes();
            return b.Length == 4 && (b[0] == 10 || (b[0] == 192 && b[1] == 168) ||
                (b[0] == 172 && b[1] >= 16 && b[1] <= 31));
        }
        internal static Uri Endpoint(string text)
        {
            Uri uri;
            if (!Uri.TryCreate(text.Trim(), UriKind.Absolute, out uri) ||
                !String.IsNullOrEmpty(uri.UserInfo) || !String.IsNullOrEmpty(uri.Query) ||
                !String.IsNullOrEmpty(uri.Fragment) ||
                (uri.AbsolutePath != "/" && uri.AbsolutePath != "/api/chain") ||
                !(uri.Scheme == "https" || (uri.Scheme == "http" && IsLocalLiteral(uri.Host))))
                throw new ArgumentException("Enter an owner-approved HTTPS IceLynx endpoint, or an explicit private LAN IP for read-only observation.");
            return new UriBuilder(uri) { Path = "/api/chain" }.Uri;
        }

        internal static async Task<string> FetchAsync(Uri endpoint, CancellationToken token)
        {
            using (var handler = new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
            using (var http = new HttpClient(handler))
            {
                http.Timeout = TimeSpan.FromSeconds(12);
                // No wallet address, credentials, chat, identity or model data is sent.
                using (var res = await http.GetAsync(endpoint, HttpCompletionOption.ResponseHeadersRead, token))
                {
                    if (!res.IsSuccessStatusCode || res.Content.Headers.ContentType == null ||
                        res.Content.Headers.ContentType.MediaType != "application/json")
                        throw new InvalidDataException("The observer did not return a chain report.");
                    if (res.Content.Headers.ContentLength.HasValue && res.Content.Headers.ContentLength.Value > MaxBytes)
                        throw new InvalidDataException("Chain report exceeds the bounded client limit.");
                    using (var source = await res.Content.ReadAsStreamAsync())
                    using (var buf = new MemoryStream())
                    {
                        var chunk = new byte[8192];
                        int n;
                        while ((n = await source.ReadAsync(chunk, 0, chunk.Length, token)) > 0)
                        {
                            if (buf.Length + n > MaxBytes) throw new InvalidDataException("Chain report exceeds the bounded client limit.");
                            buf.Write(chunk, 0, n);
                        }
                        string raw = new UTF8Encoding(false, true).GetString(buf.ToArray());
                        var obj = JsonObject.Parse(raw);
                        string net = obj.GetNamedString("network"), id = obj.GetNamedString("network_id");
                        if (!((net == "OM-REHEARSAL" && id == Rehearsal) || (net == "QOIN-RC" && id == Candidate)))
                            throw new InvalidDataException("Unexpected network; this client does not have an approved production genesis.");
                        if (!obj.GetNamedBoolean("verified"))
                            throw new InvalidDataException("Observer did not report successful replay.");
                        var count = obj.GetNamedNumber("height");
                        if (count < 0 || count > 512 || count != Math.Floor(count) || obj.GetNamedArray("blocks").Count != count)
                            throw new InvalidDataException("Inconsistent observer report.");
                        // Further chain/seed/format checks occur in the shared
                        // visual. Neither these nor a server report prove local consensus.
                        return raw;
                    }
                }
            }
        }
    }
}
