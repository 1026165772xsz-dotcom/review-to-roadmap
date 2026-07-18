$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$projectRoot = Split-Path -Parent $PSScriptRoot
$environmentFile = Join-Path $projectRoot "web\.env.local"

$form = New-Object System.Windows.Forms.Form
$form.Text = "Review -> Roadmap | Chatbox API Key"
$form.StartPosition = "CenterScreen"
$form.ClientSize = New-Object System.Drawing.Size(560, 220)
$form.FormBorderStyle = "FixedDialog"
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true

$title = New-Object System.Windows.Forms.Label
$title.Text = "Configure your local Chatbox relay key"
$title.Font = New-Object System.Drawing.Font("Segoe UI", 14, [System.Drawing.FontStyle]::Bold)
$title.AutoSize = $true
$title.Location = New-Object System.Drawing.Point(22, 20)
$form.Controls.Add($title)

$description = New-Object System.Windows.Forms.Label
$description.Text = "Paste with Ctrl+V. The value is masked and saved only to web\.env.local.`r`nProvider: chatbox | Model: [L]gemini-3.5-flash | Git ignores this file."
$description.Font = New-Object System.Drawing.Font("Segoe UI", 9)
$description.AutoSize = $true
$description.Location = New-Object System.Drawing.Point(24, 58)
$form.Controls.Add($description)

$keyBox = New-Object System.Windows.Forms.TextBox
$keyBox.Location = New-Object System.Drawing.Point(26, 104)
$keyBox.Size = New-Object System.Drawing.Size(505, 26)
$keyBox.Font = New-Object System.Drawing.Font("Segoe UI", 10)
$keyBox.UseSystemPasswordChar = $true
$form.Controls.Add($keyBox)

$saveButton = New-Object System.Windows.Forms.Button
$saveButton.Text = "Save locally"
$saveButton.Location = New-Object System.Drawing.Point(389, 153)
$saveButton.Size = New-Object System.Drawing.Size(142, 36)
$saveButton.Font = New-Object System.Drawing.Font("Segoe UI", 9, [System.Drawing.FontStyle]::Bold)
$saveButton.DialogResult = [System.Windows.Forms.DialogResult]::OK
$form.AcceptButton = $saveButton
$form.Controls.Add($saveButton)

$cancelButton = New-Object System.Windows.Forms.Button
$cancelButton.Text = "Cancel"
$cancelButton.Location = New-Object System.Drawing.Point(280, 153)
$cancelButton.Size = New-Object System.Drawing.Size(95, 36)
$cancelButton.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$form.CancelButton = $cancelButton
$form.Controls.Add($cancelButton)

$form.Add_Shown({ $keyBox.Focus() })
$result = $form.ShowDialog()

if ($result -ne [System.Windows.Forms.DialogResult]::OK) {
    exit 0
}

$plainKey = $keyBox.Text.Trim().Trim('"').Trim("'")
if ([string]::IsNullOrWhiteSpace($plainKey) -or $plainKey.Length -lt 8 -or $plainKey.Contains(" ")) {
    [System.Windows.Forms.MessageBox]::Show(
        "The pasted value does not look like an API key. Copy the full relay key without spaces and try again.",
        "Invalid API Key",
        [System.Windows.Forms.MessageBoxButtons]::OK,
        [System.Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
    $plainKey = $null
    exit 1
}

try {
    $contents = "AI_PROVIDER=chatbox`r`nAI_BASE_URL=https://bboluo.com/v1`r`nAI_API_KEY=$plainKey`r`nAI_MODEL=[L]gemini-3.5-flash`r`nAI_API_MODE=chat_completions`r`n"
    $utf8WithoutBom = New-Object System.Text.UTF8Encoding($false)
    [IO.File]::WriteAllText($environmentFile, $contents, $utf8WithoutBom)
    [System.Windows.Forms.MessageBox]::Show(
        "Saved successfully to web\.env.local. Return to Codex and reply: saved.",
        "Configuration complete",
        [System.Windows.Forms.MessageBoxButtons]::OK,
        [System.Windows.Forms.MessageBoxIcon]::Information
    ) | Out-Null
} finally {
    $plainKey = $null
    $keyBox.Clear()
    $form.Dispose()
}
