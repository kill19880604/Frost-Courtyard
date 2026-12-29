param([Parameter(Mandatory)][int]$LauncherPid,[Parameter(Mandatory)][string]$Program,[Parameter(Mandatory)][string]$Evidence,[int]$TimeoutSeconds=15)
# Read only the modal owned by the isolated Shell launch, not other apps or the user's desktop.
# Never approves or suppresses a security prompt. Cancel only our own confirmed test launch.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
$root=[Windows.Automation.AutomationElement]::RootElement
$cond=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty,$LauncherPid)
$limit=[datetime]::UtcNow.AddSeconds($TimeoutSeconds)
while([datetime]::UtcNow -lt $limit){
 $ws=$root.FindAll([Windows.Automation.TreeScope]::Children,$cond)
 foreach($w in $ws){
  $title=$w.Current.Name
  if($w.Current.ClassName -ne '#32770' -or $title -notmatch '打开文件.*安全警告|Open File.*Security Warning'){continue}
  $controls=$w.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
  $names=@($controls|% {$_.Current.Name}|? {$_})
  $flat=$names -join ' '
  $unknown=[bool]($flat -match '未知发布者|未知的发布者|无法验证.*发布者|无法验证.*发行者|未知发行商|未知的发行商|Unknown Publisher|publisher could not be verified')
  $match=[bool]($flat -like "*$Program*" -or (($flat -like '*Frost Courtyard.exe*') -and ($flat -like '*S0-QA*')))
  [ordered]@{source='normal Windows Shell start';dialog=$title;class=$w.Current.ClassName;ownerMatchesCaller=$true;targetMatchesQACandidate=$match;unknownPublisherTextObserved=$unknown;clickedRun=$false;changedWindowsSettings=$false;timeUtc=[datetime]::UtcNow.ToString('o')}|ConvertTo-Json|Set-Content -LiteralPath $Evidence
  if($match){
   $cancel=$controls|? {$_.Current.Name -match '^(取消|Cancel)(\(&.\))?$'} | Select -First 1
   if($cancel){$invoke=$null;if($cancel.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$invoke)){$invoke.Invoke()}}
  }
  return
 }
 Start-Sleep -Milliseconds 130
}
