/**
 * Paper Size Service - Windows Custom Paper Size Management
 *
 * Manages custom paper sizes (forms) in Windows via the Spooler API.
 * Uses PowerShell P/Invoke to call winspool.drv functions:
 * - AddForm: Register a new custom paper size
 * - DeleteForm: Remove a custom paper size
 * - EnumForms: List all paper sizes for a printer
 *
 * Units: Windows API uses micrometers (1/1000 mm)
 *   - 40mm = 40000 micrometers
 *   - 30mm = 30000 micrometers
 */

const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const POWERSHELL = 'powershell.exe';
const POWERSHELL_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];
const TIMEOUT = 10000;
const TEMP_DIR = os.tmpdir();

/**
 * PowerShell script to enumerate all paper sizes (forms) for a printer.
 * Returns JSON array of { name, width_mm, height_mm, isCustom }.
 */
function buildEnumFormsScript(printerName) {
  const escapedName = printerName.replace(/'/g, "''");
  return `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct FORM_INFO_1 {
    public uint Flags;
    [MarshalAs(UnmanagedType.LPWStr)] public string pName;
    public int cx;
    public int cy;
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
}

public static class WinspoolForms {
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool OpenPrinterW(string pPrinterName, out IntPtr phPrinter, IntPtr pDefault);

    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool EnumForms(IntPtr hPrinter, int Level, IntPtr pForm, int cbBuf, out int pcbNeeded, out int pcReturned);
}
"@

$printerName = '${escapedName}'
$handle = [IntPtr]::Zero

if (-not [WinspoolForms]::OpenPrinterW($printerName, [ref]$handle, [IntPtr]::Zero)) {
    $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
    throw "OpenPrinterW failed for '$printerName' (error: $err)"
}

try {
    $pcbNeeded = 0
    $pcReturned = 0
    [WinspoolForms]::EnumForms($handle, 1, [IntPtr]::Zero, 0, [ref]$pcbNeeded, [ref]$pcReturned)

    if ($pcbNeeded -eq 0) {
        '[]'
        return
    }

    $buffer = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($pcbNeeded)
    try {
        if (-not [WinspoolForms]::EnumForms($handle, 1, $buffer, $pcbNeeded, [ref]$pcbNeeded, [ref]$pcReturned)) {
            $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
            throw "EnumForms failed (error: $err)"
        }

        $formSize = [System.Runtime.InteropServices.Marshal]::SizeOf([FORM_INFO_1])
        $forms = @()

        for ($i = 0; $i -lt $pcReturned; $i++) {
            $ptr = [IntPtr]($buffer.ToInt64() + $i * $formSize)
            $form = [System.Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [FORM_INFO_1])
            $forms += @{
                name = $form.pName
                width_mm = [math]::Round($form.cx / 1000.0, 1)
                height_mm = [math]::Round($form.cy / 1000.0, 1)
                isCustom = ($form.Flags -eq 1)
            }
        }

        $forms | ConvertTo-Json -Compress
    }
    finally {
        [System.Runtime.InteropServices.Marshal]::FreeHGlobal($buffer)
    }
}
finally {
    [WinspoolForms]::ClosePrinter($handle) | Out-Null
}
`.trim();
}

/**
 * PowerShell script to add a custom paper size (form).
 *
 * @param {string} printerName - Windows printer name
 * @param {string} formName - Custom paper name (e.g., "40x30标签")
 * @param {number} width_mm - Width in millimeters
 * @param {number} height_mm - Height in millimeters
 */
function buildAddFormScript(printerName, formName, width_mm, height_mm) {
  const escapedPrinter = printerName.replace(/'/g, "''");
  const escapedForm = formName.replace(/'/g, "''");
  const cx = Math.round(width_mm * 1000);  // mm → micrometers
  const cy = Math.round(height_mm * 1000);

  return `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct FORM_INFO_1 {
    public uint Flags;
    [MarshalAs(UnmanagedType.LPWStr)] public string pName;
    public int cx;
    public int cy;
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
}

public static class WinspoolForms {
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool OpenPrinterW(string pPrinterName, out IntPtr phPrinter, IntPtr pDefault);

    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool AddForm(IntPtr hPrinter, int Level, ref FORM_INFO_1 pForm);
}
"@

$printerName = '${escapedPrinter}'
$handle = [IntPtr]::Zero

if (-not [WinspoolForms]::OpenPrinterW($printerName, [ref]$handle, [IntPtr]::Zero)) {
    $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
    throw "OpenPrinterW failed for '$printerName' (error: $err)"
}

try {
    $form = New-Object FORM_INFO_1
    $form.Flags = 1  # FORM_USER
    $form.pName = '${escapedForm}'
    $form.cx = ${cx}
    $form.cy = ${cy}
    # Imageable area: full page (0,0 to width,height)
    $form.Left = 0
    $form.Top = 0
    $form.Right = ${cx}
    $form.Bottom = ${cy}

    if (-not [WinspoolForms]::AddForm($handle, 1, [ref]$form)) {
        $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
        if ($err -eq 183) {
            throw "纸张尺寸 '${escapedForm}' 已存在"
        }
        throw "AddForm failed (error: $err)"
    }

    Write-Output "OK"
}
finally {
    [WinspoolForms]::ClosePrinter($handle) | Out-Null
}
`.trim();
}

/**
 * PowerShell script to delete a custom paper size (form).
 *
 * @param {string} printerName - Windows printer name
 * @param {string} formName - Custom paper name to delete
 */
function buildDeleteFormScript(printerName, formName) {
  const escapedPrinter = printerName.replace(/'/g, "''");
  const escapedForm = formName.replace(/'/g, "''");

  return `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class WinspoolForms {
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool OpenPrinterW(string pPrinterName, out IntPtr phPrinter, IntPtr pDefault);

    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool DeleteForm(IntPtr hPrinter, string pFormName);
}
"@

$printerName = '${escapedPrinter}'
$handle = [IntPtr]::Zero

if (-not [WinspoolForms]::OpenPrinterW($printerName, [ref]$handle, [IntPtr]::Zero)) {
    $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
    throw "OpenPrinterW failed for '$printerName' (error: $err)"
}

try {
    if (-not [WinspoolForms]::DeleteForm($handle, '${escapedForm}')) {
        $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
        if ($err -eq 2) {
            throw "纸张尺寸 '${escapedForm}' 不存在"
        }
        throw "DeleteForm failed (error: $err)"
    }

    Write-Output "OK"
}
finally {
    [WinspoolForms]::ClosePrinter($handle) | Out-Null
}
`.trim();
}

class PaperSizeService {
  /**
   * List all paper sizes (forms) for a printer.
   *
   * @param {string} printerName - Windows printer name
   * @returns {Promise<Array<{name: string, width_mm: number, height_mm: number, isCustom: boolean}>>}
   */
  async listForms(printerName) {
    if (!printerName) {
      throw new Error('打印机名称不能为空');
    }

    console.log(`[PaperSizeService] Listing forms for "${printerName}"`);
    const script = buildEnumFormsScript(printerName);
    const output = await this._runPowerShell(script, TIMEOUT);

    if (!output || output.trim() === '' || output.trim() === '[]') {
      console.log(`[PaperSizeService] No forms found for "${printerName}"`);
      return [];
    }

    try {
      const parsed = JSON.parse(output);
      const forms = Array.isArray(parsed) ? parsed : [parsed];
      console.log(`[PaperSizeService] Found ${forms.length} form(s) for "${printerName}"`);
      return forms;
    } catch (err) {
      console.warn(`[PaperSizeService] Failed to parse forms: ${err.message}`);
      return [];
    }
  }

  /**
   * Add a custom paper size (form) to a printer.
   *
   * @param {string} printerName - Windows printer name
   * @param {string} formName - Custom paper name
   * @param {number} width_mm - Width in millimeters
   * @param {number} height_mm - Height in millimeters
   * @returns {Promise<{success: boolean}>}
   */
  async addForm(printerName, formName, width_mm, height_mm) {
    if (!printerName) throw new Error('打印机名称不能为空');
    if (!formName) throw new Error('纸张名称不能为空');
    if (width_mm <= 0 || height_mm <= 0) throw new Error('宽度和高度必须大于 0');

    console.log(`[PaperSizeService] Adding form "${formName}" (${width_mm}x${height_mm}mm) to "${printerName}"`);

    const script = buildAddFormScript(printerName, formName, width_mm, height_mm);
    const result = await this._runPowerShell(script, TIMEOUT);

    if (result && result.trim() === 'OK') {
      console.log(`[PaperSizeService] Form "${formName}" added successfully`);
      return { success: true };
    }

    throw new Error(`添加纸张尺寸失败: ${result || '无输出'}`);
  }

  /**
   * Delete a custom paper size (form) from a printer.
   *
   * @param {string} printerName - Windows printer name
   * @param {string} formName - Custom paper name to delete
   * @returns {Promise<{success: boolean}>}
   */
  async deleteForm(printerName, formName) {
    if (!printerName) throw new Error('打印机名称不能为空');
    if (!formName) throw new Error('纸张名称不能为空');

    console.log(`[PaperSizeService] Deleting form "${formName}" from "${printerName}"`);

    const script = buildDeleteFormScript(printerName, formName);
    const result = await this._runPowerShell(script, TIMEOUT);

    if (result && result.trim() === 'OK') {
      console.log(`[PaperSizeService] Form "${formName}" deleted successfully`);
      return { success: true };
    }

    throw new Error(`删除纸张尺寸失败: ${result || '无输出'}`);
  }

  /**
   * Run PowerShell script using temp file for reliable encoding.
   *
   * @param {string} script - PowerShell script
   * @param {number} timeout - Timeout in milliseconds
   * @returns {Promise<string>} stdout
   * @private
   */
  _runPowerShell(script, timeout = 10000) {
    return new Promise((resolve, reject) => {
      const scriptFile = path.join(
        TEMP_DIR,
        `dedalix-paper-${process.pid}-${Date.now()}.ps1`
      );

      const BOM = '﻿';
      fs.writeFileSync(scriptFile, BOM + script, 'utf-8');

      const args = [...POWERSHELL_ARGS, '-File', scriptFile];

      const child = execFile(POWERSHELL, args, {
        timeout,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        encoding: 'utf-8',
      }, (error, stdout, stderr) => {
        try { fs.unlinkSync(scriptFile); } catch (e) {}

        if (error) {
          if (error.killed) {
            reject(new Error(`PowerShell 命令执行超时 (${timeout / 1000}秒)`));
          } else {
            const errMsg = stderr ? stderr.trim() : error.message;
            reject(new Error(`PowerShell 执行失败: ${errMsg}`));
          }
          return;
        }

        if (stderr && stderr.trim()) {
          console.warn('[PaperSizeService] PowerShell stderr:', stderr.trim());
        }

        resolve(stdout ? stdout.trim() : '');
      });
    });
  }
}

module.exports = PaperSizeService;
