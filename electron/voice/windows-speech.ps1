param(
  [string]$WakeWord = "timer",
  [double]$MinConfidence = 0.62,
  [int]$ParentPid = 0,
  [string]$ExtraTags = ""
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Emit-Json($obj) {
  $json = $obj | ConvertTo-Json -Compress
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

try {
  Add-Type -AssemblyName System.Speech
} catch {
  Emit-Json @{
    type = "error"
    code = "ASSEMBLY_LOAD_FAILED"
    message = "Failed to load .NET System.Speech.Recognition: $($_.Exception.Message)"
  }
  exit 0
}

$recognizers = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
if (-not $recognizers -or $recognizers.Count -eq 0) {
  Emit-Json @{
    type = "error"
    code = "NO_RECOGNIZER"
    message = "No Windows Speech recognizer installed. Enable English Speech in Windows Settings -> Time & language -> Speech."
  }
  exit 0
}

$selected = $null
foreach ($targetCulture in @("en-IN", "en-US", "en-GB")) {
  $match = $recognizers | Where-Object { $_.Culture.Name -eq $targetCulture } | Select-Object -First 1
  if ($match) {
    $selected = $match
    break
  }
}
if (-not $selected) {
  $selected = $recognizers | Where-Object { $_.Culture.Name -like "en-*" } | Select-Object -First 1
}
if (-not $selected) {
  $selected = $recognizers | Select-Object -First 1
}

$cleanWake = ($WakeWord -replace '[^a-zA-Z0-9\s]', ' ').Trim()
if ([string]::IsNullOrWhiteSpace($cleanWake)) {
  $cleanWake = "timer"
}

function New-Choices([string[]]$items) {
  $c = New-Object System.Speech.Recognition.Choices
  foreach ($item in $items) {
    $c.Add($item)
  }
  return $c
}

function Add-BuiltGrammar($engine, $builder, [string]$name) {
  $g = New-Object System.Speech.Recognition.Grammar($builder)
  $g.Name = $name
  $engine.LoadGrammar($g)
}

try {
  $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine($selected.Culture)
} catch {
  Emit-Json @{
    type = "error"
    code = "ENGINE_INIT_FAILED"
    message = "Could not start SpeechRecognitionEngine: $($_.Exception.Message)"
  }
  exit 0
}

try {
  $wakeChoices = New-Choices @($cleanWake)

  # 1. Core simple commands
  $simplePhrases = New-Choices @(
    "pause", "hold",
    "resume", "continue", "unpause",
    "save", "save and reset", "finish", "done",
    "total", "daily total", "today total", "today's total", "how much today", "status",
    "start", "begin", "next", "save and start", "save and start next", "save and next"
  )
  $gbSimple = New-Object System.Speech.Recognition.GrammarBuilder
  $gbSimple.Append($wakeChoices)
  $gbSimple.Append($simplePhrases)
  Add-BuiltGrammar $engine $gbSimple "core-simple"

  # 2. Subtract durations
  $subVerbs = New-Choices @("minus", "subtract", "remove", "deduct")
  $minuteNums = New-Choices (1..180 | ForEach-Object { [string]$_ })
  $minuteUnits = New-Choices @("minute", "minutes")
  $hourNums = New-Choices (1..6 | ForEach-Object { [string]$_ })
  $hourUnits = New-Choices @("hour", "hours")
  $specialDurations = New-Choices @(
    "an hour", "half an hour", "half hour", "quarter hour",
    "one and a half hours", "two and a half hours", "an hour and a half"
  )

  $gbSubMinUnit = New-Object System.Speech.Recognition.GrammarBuilder
  $gbSubMinUnit.Append($wakeChoices)
  $gbSubMinUnit.Append($subVerbs)
  $gbSubMinUnit.Append($minuteNums)
  $gbSubMinUnit.Append($minuteUnits)
  Add-BuiltGrammar $engine $gbSubMinUnit "sub-min-unit"

  $gbSubMinBare = New-Object System.Speech.Recognition.GrammarBuilder
  $gbSubMinBare.Append($wakeChoices)
  $gbSubMinBare.Append($subVerbs)
  $gbSubMinBare.Append($minuteNums)
  Add-BuiltGrammar $engine $gbSubMinBare "sub-min-bare"

  $gbSubHr = New-Object System.Speech.Recognition.GrammarBuilder
  $gbSubHr.Append($wakeChoices)
  $gbSubHr.Append($subVerbs)
  $gbSubHr.Append($hourNums)
  $gbSubHr.Append($hourUnits)
  Add-BuiltGrammar $engine $gbSubHr "sub-hours"

  $gbSubSpecial = New-Object System.Speech.Recognition.GrammarBuilder
  $gbSubSpecial.Append($wakeChoices)
  $gbSubSpecial.Append($subVerbs)
  $gbSubSpecial.Append($specialDurations)
  Add-BuiltGrammar $engine $gbSubSpecial "sub-special"

  # 3. Start & Next session/lecture commands (with universal focus phrases, GATE subjects, custom tags, and lecture codes)
  $lecVerbs = New-Choices @("start", "begin", "next", "save and start", "save and start next", "save and next")
  $baseSubjects = @(
    # Universal Focus presets & common focus targets
    "deep work", "work", "coding", "programming", "code",
    "reading", "read", "writing", "write",
    "planning", "plan", "study", "studying",
    "system design", "dsa", "practice", "notes", "general",
    # GATE CS subjects & aliases
    "EM", "DM", "GA", "OS", "DBMS", "CN", "COA", "TOC", "CD", "DL", "DS", "Algo", "Revision", "Rev", "C",
    "engineering math", "engineering mathematics", "discrete math", "discrete mathematics",
    "aptitude", "general aptitude", "operating system", "operating systems", "database", "databases",
    "networks", "computer networks", "computer organization", "theory of computation",
    "digital logic", "data structures", "algorithms", "compiler", "compiler design", "c programming"
  )
  $seenSubjects = @{}
  $subjectList = New-Object System.Collections.Generic.List[string]
  foreach ($s in $baseSubjects) {
    $norm = ($s -replace '\s+', ' ').Trim()
    if (-not [string]::IsNullOrWhiteSpace($norm)) {
      $key = $norm.ToLowerInvariant()
      if (-not $seenSubjects.ContainsKey($key)) {
        $seenSubjects[$key] = $true
        $subjectList.Add($norm)
      }
    }
  }
  if (-not [string]::IsNullOrWhiteSpace($ExtraTags)) {
    foreach ($rawTag in ($ExtraTags -split ',')) {
      $cleanTag = ($rawTag -replace '[^a-zA-Z0-9\s\-]', ' ' -replace '\s+', ' ').Trim()
      if (-not [string]::IsNullOrWhiteSpace($cleanTag) -and $cleanTag.Length -le 40) {
        $key = $cleanTag.ToLowerInvariant()
        if (-not $seenSubjects.ContainsKey($key)) {
          $seenSubjects[$key] = $true
          $subjectList.Add($cleanTag)
        }
      }
    }
  }
  $subjects = New-Choices ($subjectList.ToArray())
  $lecNums = New-Choices (1..60 | ForEach-Object { [string]$_ })
  $lecLetters = New-Choices @("A", "B", "C", "D", "E", "F", "G", "H")
  $lecWord = New-Choices @("lecture", "session")

  # "$wake start/next <subject>"
  $gbVerbSubj = New-Object System.Speech.Recognition.GrammarBuilder
  $gbVerbSubj.Append($wakeChoices)
  $gbVerbSubj.Append($lecVerbs)
  $gbVerbSubj.Append($subjects)
  Add-BuiltGrammar $engine $gbVerbSubj "verb-subject"

  # "$wake start/next <num>" and "$wake start/next lecture <num>"
  $gbVerbNum = New-Object System.Speech.Recognition.GrammarBuilder
  $gbVerbNum.Append($wakeChoices)
  $gbVerbNum.Append($lecVerbs)
  $gbVerbNum.Append($lecNums)
  Add-BuiltGrammar $engine $gbVerbNum "verb-num"

  $gbVerbLecNum = New-Object System.Speech.Recognition.GrammarBuilder
  $gbVerbLecNum.Append($wakeChoices)
  $gbVerbLecNum.Append($lecVerbs)
  $gbVerbLecNum.Append($lecWord)
  $gbVerbLecNum.Append($lecNums)
  Add-BuiltGrammar $engine $gbVerbLecNum "verb-lec-num"

  # "$wake start/next <num> <A..H>" and "$wake start/next lecture <num> <A..H>"
  $gbVerbNumLet = New-Object System.Speech.Recognition.GrammarBuilder
  $gbVerbNumLet.Append($wakeChoices)
  $gbVerbNumLet.Append($lecVerbs)
  $gbVerbNumLet.Append($lecNums)
  $gbVerbNumLet.Append($lecLetters)
  Add-BuiltGrammar $engine $gbVerbNumLet "verb-num-let"

  $gbVerbLecNumLet = New-Object System.Speech.Recognition.GrammarBuilder
  $gbVerbLecNumLet.Append($wakeChoices)
  $gbVerbLecNumLet.Append($lecVerbs)
  $gbVerbLecNumLet.Append($lecWord)
  $gbVerbLecNumLet.Append($lecNums)
  $gbVerbLecNumLet.Append($lecLetters)
  Add-BuiltGrammar $engine $gbVerbLecNumLet "verb-lec-num-let"

  # "$wake start/next <subject> <num> (<A..H>)" and with "lecture"
  $gbVerbSubjNum = New-Object System.Speech.Recognition.GrammarBuilder
  $gbVerbSubjNum.Append($wakeChoices)
  $gbVerbSubjNum.Append($lecVerbs)
  $gbVerbSubjNum.Append($subjects)
  $gbVerbSubjNum.Append($lecNums)
  Add-BuiltGrammar $engine $gbVerbSubjNum "verb-subj-num"

  $gbVerbSubjNumLet = New-Object System.Speech.Recognition.GrammarBuilder
  $gbVerbSubjNumLet.Append($wakeChoices)
  $gbVerbSubjNumLet.Append($lecVerbs)
  $gbVerbSubjNumLet.Append($subjects)
  $gbVerbSubjNumLet.Append($lecNums)
  $gbVerbSubjNumLet.Append($lecLetters)
  Add-BuiltGrammar $engine $gbVerbSubjNumLet "verb-subj-num-let"

  $gbVerbSubjLecNumLet = New-Object System.Speech.Recognition.GrammarBuilder
  $gbVerbSubjLecNumLet.Append($wakeChoices)
  $gbVerbSubjLecNumLet.Append($lecVerbs)
  $gbVerbSubjLecNumLet.Append($subjects)
  $gbVerbSubjLecNumLet.Append($lecWord)
  $gbVerbSubjLecNumLet.Append($lecNums)
  $gbVerbSubjLecNumLet.Append($lecLetters)
  Add-BuiltGrammar $engine $gbVerbSubjLecNumLet "verb-subj-lec-num-let"
} catch {
  Emit-Json @{
    type = "error"
    code = "GRAMMAR_BUILD_FAILED"
    message = "Failed to build speech grammar: $($_.Exception.Message)"
  }
  $engine.Dispose()
  exit 0
}

try {
  $engine.SetInputToDefaultAudioDevice()
} catch {
  Emit-Json @{
    type = "error"
    code = "NO_AUDIO_INPUT"
    message = "No microphone / default audio input device found."
  }
  $engine.Dispose()
  exit 0
}

$sharedState = [hashtable]::Synchronized(@{
  minConf = [double]$MinConfidence
  shuttingDown = $false
  stoppedUnexpectedly = $false
})

$eventSub = Register-ObjectEvent -InputObject $engine -EventName SpeechRecognized -MessageData $sharedState -Action {
  $res = $EventArgs.Result
  $state = $Event.MessageData
  if ($res -and $res.Confidence -ge $state.minConf -and -not [string]::IsNullOrWhiteSpace($res.Text)) {
    $payload = @{
      type = "transcript"
      text = $res.Text
      confidence = [Math]::Round([double]$res.Confidence, 3)
    } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($payload)
    [Console]::Out.Flush()
  }
}

$completedSub = Register-ObjectEvent -InputObject $engine -EventName RecognizeCompleted -MessageData $sharedState -Action {
  $state = $Event.MessageData
  if (-not $state.shuttingDown) {
    $errMsg = "Microphone disconnected or audio input stopped."
    if ($EventArgs -and $EventArgs.Error -and -not [string]::IsNullOrWhiteSpace($EventArgs.Error.Message)) {
      $errMsg = "Audio input stopped: $($EventArgs.Error.Message)"
    }
    $payload = @{
      type = "error"
      code = "MIC_DISCONNECTED"
      message = $errMsg
    } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($payload)
    [Console]::Out.Flush()
    $state.stoppedUnexpectedly = $true
  }
}

try {
  $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
  Emit-Json @{
    type = "ready"
    locale = $selected.Culture.Name
  }

  $stdinTask = $null
  if ([Console]::IsInputRedirected) {
    $stdinTask = [Console]::In.ReadLineAsync()
  }

  while ($true) {
    Start-Sleep -Milliseconds 250

    if ($sharedState.stoppedUnexpectedly) {
      break
    }

    if ($stdinTask -ne $null -and $stdinTask.IsCompleted) {
      $line = $stdinTask.Result
      if ($null -eq $line -or $line.Trim() -eq "quit") {
        $sharedState.shuttingDown = $true
        break
      }
      $stdinTask = [Console]::In.ReadLineAsync()
    }

    if ($ParentPid -gt 0) {
      $parentAlive = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue
      if (-not $parentAlive) {
        $sharedState.shuttingDown = $true
        break
      }
    }
  }
} finally {
  $sharedState.shuttingDown = $true
  try { $engine.RecognizeAsyncCancel() } catch {}
  if ($eventSub) {
    try { Unregister-Event -SubscriptionId $eventSub.Id -ErrorAction SilentlyContinue } catch {}
  }
  if ($completedSub) {
    try { Unregister-Event -SubscriptionId $completedSub.Id -ErrorAction SilentlyContinue } catch {}
  }
  try { $engine.Dispose() } catch {}
}
