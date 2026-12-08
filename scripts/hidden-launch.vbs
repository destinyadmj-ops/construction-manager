' Run a command with NO window and wait for it (ASCII only).
' Usage: wscript.exe //B //Nologo hidden-launch.vbs <target> [args...]
' Every argument is wrapped in double quotes. The exit code of the target is returned,
' so Task Scheduler keeps MultipleInstances=IgnoreNew and records the result.
Option Explicit

Dim i, cmd, shell, rc
If WScript.Arguments.Count = 0 Then WScript.Quit 64

cmd = ""
For i = 0 To WScript.Arguments.Count - 1
  If i > 0 Then cmd = cmd & " "
  cmd = cmd & Chr(34) & Replace(WScript.Arguments(i), Chr(34), "\" & Chr(34)) & Chr(34)
Next

Set shell = CreateObject("WScript.Shell")
rc = shell.Run(cmd, 0, True)
WScript.Quit rc
