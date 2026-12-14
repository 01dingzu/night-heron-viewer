' 静默启动「水墨鸟谱看图」本地服务，不弹黑窗。
' 双击可手动拉起；同一份已放入 Windows 启动文件夹，登录后自动运行。
Option Explicit
Dim sh, fso, nodeExe, script, root
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = "C:\Users\liusiying\WorkBuddy\2026-10-19-14-52-50\night-heron-viewer"
nodeExe = "C:\Users\liusiying\.workbuddy\binaries\node\versions\22.23.4-6\node.exe"
If Not fso.FileExists(nodeExe) Then nodeExe = "node"
script = root & "\serve.cjs"
If fso.FileExists(script) Then
  sh.Run """" & nodeExe & """ """ & script & """", 0, False
End If
