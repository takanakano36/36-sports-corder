@echo off
chcp 65001 > nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\hdmi_output.ps1" -Screen 1500x420 %*
