' Open Focus Reader in its own window (Edge or Chrome app mode); start the server first if needed.
Option Explicit
Dim sh, fso, root, url, i, browser
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)))
url = "http://127.0.0.1:8765/"

If Not IsUp() Then
  sh.Run "wscript.exe """ & root & "\tools\windows\server.vbs""", 0, False
  For i = 1 To 80
    WScript.Sleep 250
    If IsUp() Then Exit For
  Next
End If

' Already open: bring that window to the front instead of opening another one
' (page titles are "Focus Reader" or "<paper> - Focus Reader"; AppActivate matches the start or the end of a title)
If sh.AppActivate("Focus Reader") Then WScript.Quit

browser = FindBrowser()
If browser <> "" Then
  sh.Run """" & browser & """ --app=" & url, 1, False
Else
  sh.Run url, 1, False
End If

Function IsUp()
  Dim http
  IsUp = False
  On Error Resume Next
  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  http.setTimeouts 500, 500, 500, 800
  http.Open "GET", url, False
  http.Send
  If Err.Number = 0 Then
    If http.Status = 200 Then IsUp = True
  End If
  Err.Clear
  On Error GoTo 0
End Function

Function FindBrowser()
  Dim candidates, p
  candidates = Array( _
    sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Microsoft\Edge\Application\msedge.exe", _
    sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\Microsoft\Edge\Application\msedge.exe", _
    sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\Google\Chrome\Application\chrome.exe", _
    sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Google\Chrome\Application\chrome.exe", _
    sh.ExpandEnvironmentStrings("%LocalAppData%") & "\Google\Chrome\Application\chrome.exe")
  FindBrowser = ""
  For Each p In candidates
    If fso.FileExists(p) Then
      FindBrowser = p
      Exit Function
    End If
  Next
End Function
