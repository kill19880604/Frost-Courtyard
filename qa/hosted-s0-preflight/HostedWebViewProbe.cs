// Harmless first-party visible WebView2 preflight only. No old app, accounts, model or provider.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal static class HostedWebViewProbe {
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("shell32.dll")] private static extern int SHGetKnownFolderPath(ref Guid id,uint flags,IntPtr token,out IntPtr result);
    [DllImport("ole32.dll")] private static extern void CoTaskMemFree(IntPtr p);
    private static string Root, Nonce, Result, Profile, ExpectedRuntime, Url, CloseFile, RunnerSidHash;
    private static bool Written, Success;
    private static int Elapse;
    private static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
    private static string Env(string name) { return Environment.GetEnvironmentVariable(name)??""; }
    private static bool OrdinaryDir(string value) {
        return Directory.Exists(value)&&(File.GetAttributes(value)&FileAttributes.ReparsePoint)==0;
    }
    private static bool Same(string a,string b) {
        return String.Equals(Path.GetFullPath(a).TrimEnd('\\'),Path.GetFullPath(b).TrimEnd('\\'),StringComparison.OrdinalIgnoreCase);
    }
    private static string HashString(string s) {
        using(SHA256 h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(Encoding.UTF8.GetBytes(s))).Replace("-","").ToLowerInvariant();
    }
    private static string ActualWindowsProfile() {
        Guid id=new Guid("5E6C858F-0E22-4760-9AFE-EA3317B67173");
        IntPtr result=IntPtr.Zero;
        int hr=SHGetKnownFolderPath(ref id,0,IntPtr.Zero,out result);
        if(hr!=0||result==IntPtr.Zero)throw new InvalidOperationException("known-folder proof failed");
        try { return Marshal.PtrToStringUni(result); }
        finally { CoTaskMemFree(result); }
    }
    private static int SensitiveEnvironmentCount() {
        Regex bad=new Regex("^(GITHUB_TOKEN|GH_TOKEN|ACTIONS_RUNTIME_TOKEN|ACTIONS_ID_TOKEN_REQUEST_TOKEN|OPENAI.*|ANTHROPIC.*|GOOGLE.*|CODEX.*|AGY.*|QQ.*|AZURE_CLIENT_SECRET|.*API_KEY|.*ACCESS_TOKEN)$",RegexOptions.IgnoreCase);
        int count=0; foreach(DictionaryEntry item in Environment.GetEnvironmentVariables())if(bad.IsMatch((string)item.Key))count++;
        return count;
    }
    private static void Emit(Dictionary<string,object> result) {
        if(Written)return;
        result["schema"]=1;result["nonce"]=Nonce;
        string pending=Result+".pending-"+Guid.NewGuid().ToString("N");
        using(FileStream f=new FileStream(pending,FileMode.CreateNew,FileAccess.Write,FileShare.None)){
            byte[] bytes=new UTF8Encoding(false).GetBytes(Json.Serialize(result));f.Write(bytes,0,bytes.Length);f.Flush(true);
        }
        File.Move(pending,Result); // Never replace an existing receipt; readers only see completed JSON.
        Written=true;
    }
    private static void Fail(Form form,string kind) {
        if(!Written)Emit(new Dictionary<string,object>{{"passed",false},{"failureKind",kind}});
        Success=false; form.Close();
    }
    [STAThread] private static int Main() {
        try {
            Root=Env("FROST_HOSTED_PROBE_ROOT");Nonce=Env("FROST_HOSTED_PROBE_NONCE");
            ExpectedRuntime=Env("FROST_HOSTED_PROBE_RUNTIME");RunnerSidHash=Env("FROST_HOSTED_RUNNER_SID_HASH");
            int port;
            if(!Path.IsPathRooted(Root)||!OrdinaryDir(Root)||!Regex.IsMatch(Nonce,"^[0-9a-f]{32}$")||
               !Regex.IsMatch(ExpectedRuntime,@"^\d+\.\d+\.\d+\.\d+$")||
               !Regex.IsMatch(RunnerSidHash,"^[0-9a-f]{64}$")||
               !Int32.TryParse(Env("FROST_HOSTED_PROBE_PORT"),out port)||port<1024||port>65535) return 3;
            // Do not run this harmless probe outside the exact ordinary hosted Programs test tree.
            if(!Path.GetFileName(Root).StartsWith("FrostS0HostedPreflight-",StringComparison.Ordinal)||
               Process.GetCurrentProcess().SessionId==0) return 3;
            Result=Path.Combine(Root,"probe-result.json");Profile=Path.Combine(Root,"webview2-empty-profile");
            CloseFile=Path.Combine(Root,"close-probe");
            if(File.Exists(Result)||Directory.Exists(Profile)||File.Exists(Profile)||File.Exists(CloseFile))return 3;
            Url="http://127.0.0.1:"+port+"/probe/";
            Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
            Form form=new Form();form.Text="Frost S0 hosted benign WebView2 probe";form.Width=640;form.Height=420;form.StartPosition=FormStartPosition.CenterScreen;
            WebView2 web=new WebView2();web.Dock=DockStyle.Fill;form.Controls.Add(web);
            System.Windows.Forms.Timer timer=new System.Windows.Forms.Timer();timer.Interval=250;
            timer.Tick+=(sender,args)=>{
                Elapse+=250;
                if(File.Exists(CloseFile)&&Written){timer.Stop();form.Close();}
                else if(Elapse>=18000){if(!Written)Fail(form,"probe-timeout");else{timer.Stop();form.Close();}}
            };
            form.Shown+=async (sender,args)=>{
                try {
                    if(SensitiveEnvironmentCount()!=0)throw new InvalidOperationException("sensitive environment");
                    Directory.CreateDirectory(Profile);
                    CoreWebView2Environment env=await CoreWebView2Environment.CreateAsync(null,Profile,null);
                    if(!Same(env.UserDataFolder,Profile)||!OrdinaryDir(Profile)||!env.BrowserVersionString.StartsWith(ExpectedRuntime,StringComparison.Ordinal))throw new InvalidOperationException("runtime or profile mismatch");
                    await web.EnsureCoreWebView2Async(env);
                    CoreWebView2 core=web.CoreWebView2;
                    core.Settings.AreDevToolsEnabled=false;core.Settings.AreHostObjectsAllowed=false;
                    core.NavigationStarting+=(o,a)=>{if(!String.Equals(a.Uri,Url,StringComparison.Ordinal)&&a.Uri!="about:blank")a.Cancel=true;};
                    core.NewWindowRequested+=(o,a)=>{a.Handled=true;};
                    core.PermissionRequested+=(o,a)=>{a.State=CoreWebView2PermissionState.Deny;};
                    core.NavigationCompleted+=async (o,a)=>{
                        try {
                            if(Written)return;
                            if(!a.IsSuccess||core.Source!=Url){Fail(form,"local-navigation-failed");return;}
                            string got=Json.Deserialize<string>(await core.ExecuteScriptAsync("document.title"));
                            if(got!="FROST-PROBE-"+Nonce){Fail(form,"local-dom-mismatch");return;}
                            IntPtr foreground=GetForegroundWindow();
                            bool visible=IsWindowVisible(form.Handle)&&form.Visible;
                            bool foregroundOwned=foreground==form.Handle||GetAncestor(foreground,2)==form.Handle;
                            WindowsIdentity who=WindowsIdentity.GetCurrent();
                            bool sameRunner=HashString(who.User.Value)==RunnerSidHash;
                            bool admin=new WindowsPrincipal(who).IsInRole(WindowsBuiltInRole.Administrator);
                            bool freshKnownProfile=Same(ActualWindowsProfile(),Path.Combine(Root,"synthetic-home"));
                            bool envMatched=Same(Env("USERPROFILE"),Path.Combine(Root,"synthetic-home"));
                            Success=visible&&foregroundOwned&&envMatched;
                            Emit(new Dictionary<string,object>{{"passed",Success},{"windowVisible",visible},{"foregroundOwned",foregroundOwned},
                                {"loopbackDomExact",true},{"userDataFolderExact",true},{"runtimeVersion",env.BrowserVersionString},
                                {"browserPid",(int)core.BrowserProcessId},{"probePid",Process.GetCurrentProcess().Id},
                                {"sessionId",Process.GetCurrentProcess().SessionId},{"windowHandle",form.Handle.ToInt64()},
                                {"syntheticEnvironmentMatched",envMatched},{"sensitiveEnvironmentCount",0},
                                {"sameWindowsUserAsRunner",sameRunner},{"tokenIsAdmin",admin},
                                {"actualKnownFolderIsSyntheticHome",freshKnownProfile},
                                {"independentStandardProfileProven",!sameRunner&&!admin&&freshKnownProfile}});
                        }catch(Exception ex){Fail(form,ex.GetType().Name);}
                    };
                    core.Navigate(Url);
                }catch(Exception ex){Fail(form,ex.GetType().Name);}
            };
            timer.Start();Application.Run(form);timer.Dispose();web.Dispose();form.Dispose();
            return Success?0:4;
        }catch{return 5;}
    }
}

