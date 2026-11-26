# Generates SYNTHETIC English technical-terminology clips with the built-in Windows SAPI voices (offline, free).
# These are labelled synthetic in every report; they complement (not replace) real FLEURS speech.
param([string]$Out = "$PSScriptRoot\..\data\tts_technical")
Add-Type -AssemblyName System.Speech
New-Item -ItemType Directory -Force $Out | Out-Null
$sentences = @(
  "We fine-tune a large language model on a small dataset to reduce overfitting.",
  "The transformer architecture relies on self-attention instead of recurrence.",
  "Backpropagation computes the gradient of the loss with respect to every weight.",
  "Quantization to INT8 reduces memory and speeds up inference on the CPU.",
  "Retrieval augmented generation combines a vector database with a language model.",
  "The tokenizer splits the prompt into tokens before computing the embeddings.",
  "Gradient descent updates the parameters in the direction that lowers the loss.",
  "A convolutional neural network extracts features from images with learned filters."
)
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$voices = @("Microsoft David Desktop", "Microsoft Zira Desktop")
$manifest = @()
for ($i = 0; $i -lt $sentences.Count; $i++) {
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $s.SelectVoice($voices[$i % 2])
  $s.Rate = 0
  $f = Join-Path $Out ("tech_{0:D2}.wav" -f $i)
  $s.SetOutputToWaveFile($f, $fmt)
  $s.Speak($sentences[$i])
  $s.Dispose()
  $manifest += (@{ file = ("tts_technical/tech_{0:D2}.wav" -f $i); lang = "en"; text = $sentences[$i]; synthetic = $true } | ConvertTo-Json -Compress)
}
[System.IO.File]::WriteAllLines((Join-Path $Out "manifest.jsonl"), $manifest, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "wrote $($sentences.Count) clips to $Out"
