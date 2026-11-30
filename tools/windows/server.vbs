' Focus Reader background server: runs "node server.mjs" without a console window.
' Started at login (Startup folder shortcut) and by open.vbs when the server is not running.
Option Explicit
Dim sh, fso, root
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)))
sh.CurrentDirectory = root
If Not fso.FolderExists(root & "\data") Then fso.CreateFolder(root & "\data")
sh.Run "cmd /c node server.mjs >> data\server.log 2>&1", 0, False
