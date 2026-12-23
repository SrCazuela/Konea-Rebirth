param(
  [Parameter(Mandatory = $true)][string]$Archive,
  [Parameter(Mandatory = $true)][string]$Destination
)
$ErrorActionPreference = 'Stop'
# El archivo ya fue verificado por SHA256 antes de llegar a este paso.
Expand-Archive -LiteralPath $Archive -DestinationPath $Destination -Force
