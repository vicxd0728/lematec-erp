#requires -Version 7.2
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Root,[Parameter(Mandatory)][string]$RootId,
      [string]$StatePath=(Join-Path $env:LOCALAPPDATA 'LEMATEC\InstructionDrive'),
      [switch]$ProvisionOnly,[switch]$AuditOnly)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$api='https://green-wave-c22f.vic-e93.workers.dev/api'
$labels='01 成品照片','02 爆炸圖','03 前置作業','04 組裝步驟','05 品檢標準','06 教學影片','07 正式核准版'
function Get-DriveFolderId([string]$Path){
    $item=Get-Item -LiteralPath $Path -Force
    if(!$item.PSIsContainer -or $item.LinkType){throw "非原始資料夾 $Path"}
    $id=(Get-Content -LiteralPath $Path -Stream user.drive.id -Raw).Trim()
    if($id -cnotmatch '^[a-zA-Z0-9_-]{15,100}$'){throw "等待雲端同步 $Path"}
    return $id
}
function Get-AssemblyList($Inventory,$Bom){
    if(!$Inventory.ok -or !$Bom.ok -or $Inventory.source -ne 'supabase' -or $Bom.source -ne 'supabase' -or
       !$Inventory.count -or !$Bom.row_count -or $Inventory.count -ne $Inventory.materials.Count -or
       $Bom.row_count -ne $Bom.rows.Count){throw '正式料號或 BOM 不完整'}
    $parents=@{};$skus=@{};$ids=@{};$output=@()
    foreach($row in $Bom.rows){
        if($row.parent_sku -match '^S-'){continue}
        if(!$row.parent_notion_page_id -or !$row.child_notion_page_id -or $row.quantity -le 0 -or $row.parent_notion_page_id -eq $row.child_notion_page_id){throw 'BOM 關聯異常'}
        $parents[$row.parent_notion_page_id]=$true
    }
    foreach($m in $Inventory.materials){
        if($m.type -ne '成品' -or !$m.notion_page_id -or !$parents.ContainsKey($m.notion_page_id) -or $m.sku.Trim() -match '^S-'){continue}
        $id=([guid]::Parse($m.supabase_id)).ToString()
        $sku=$m.sku.Trim()
        if(!$sku -or $sku.Length -gt 140 -or $sku -match '[<>:"/\\|?*\x00-\x1f]|[.]$|^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(\.|$)' -or $ids[$id] -or $skus[$sku]){throw "料號重複或不適合作為資料夾名稱 $sku"}
        $ids[$id]=$true;$skus[$sku]=$true
        $output+=@{id=$id;sku=$sku}
    }
    if(!$output.Count){throw '找不到組裝成品，保留現有索引'}
    return $output
}
function Save-LocalIndex {
    $temp=Join-Path $StatePath 'pending.json'
    $index|ConvertTo-Json -Depth 8 -Compress|Set-Content -LiteralPath $temp -Encoding utf8NoBOM
    [IO.File]::Move($temp,$stateFile,$true)
}
function Sync-Folder([string]$Parent,[string]$Name,[hashtable]$Entry,[string]$Key){
    $path=Join-Path $Parent $Name
    if(![IO.Directory]::Exists($path)){
        if($Entry[$Key] -or $AuditOnly){throw "已關聯資料夾未就緒 $Name"}
        [void][IO.Directory]::CreateDirectory($path)
        $script:created++
    }
    $actual=Get-DriveFolderId $path
    if($Entry[$Key] -and $Entry[$Key] -cne $actual){throw "資料夾 ID 不符 $Name"}
    if(!$Entry[$Key]){$Entry[$Key]=$actual;Save-LocalIndex}
    return $path
}
function Sync-Assembly($m){
    $id=$m.id;$sku=$m.sku
    $record=$index[$id]
    if(!$record){
        if($AuditOnly -or [IO.Directory]::Exists((Join-Path $Root $sku)) -or $names[$sku]){throw "同名未核對 $sku"}
        $record=@{sku=$sku;children=@{}}
        $index[$id]=$record;$names[$sku]=$id
        Save-LocalIndex
    }
    if($record.sku -cne $sku){
        $old=Join-Path $Root $record.sku
        $new=Join-Path $Root $sku
        if($AuditOnly -or !$record.folder -or ($names[$sku] -and $names[$sku] -ne $id)){throw "待核對更名 $sku"}
        if(![IO.Directory]::Exists($new)){
            if((Get-DriveFolderId $old) -cne $record.folder){throw "原資料夾 ID 異常 $sku"}
            Rename-Item -LiteralPath $old -NewName $sku
        }
        if((Get-DriveFolderId $new) -cne $record.folder){throw "更名後 ID 不同 $sku"}
        $names.Remove($record.sku);$names[$sku]=$id;$record.sku=$sku;Save-LocalIndex
    }
    $dir=Sync-Folder $Root $sku $record 'folder'
    $pending=$false
    foreach($label in $labels){
        try{$null=Sync-Folder $dir $label $record.children $label}
        catch{Write-Warning $_.Exception.Message;$pending=$true}
    }
    if($pending){throw '子資料夾尚未完成核對'}
    return @{id=$id;sku=$sku;folder=$record.folder;sections=@($labels|ForEach-Object {$record.children[$_]})}
}
function Invoke-DriveSync {
    if((Get-DriveFolderId $Root) -cne $RootId){throw 'Drive 主目錄或帳號不符'}
    $headers=@{'X-ERP-Role'='vic';Authorization='Bearer '+$env:NOTION_TOKEN}
    $argsHttp=@{MaximumRedirection=0;TimeoutSec=60;ErrorAction='Stop'}
    $items=@(Get-AssemblyList (Invoke-RestMethod "$api/inventory/list?limit=20000" @argsHttp) (Invoke-RestMethod "$api/inventory/bom/list" @argsHttp))
    $stateFile=Join-Path $StatePath 'index.json'
    $index=if(Test-Path -LiteralPath $stateFile){Get-Content -LiteralPath $stateFile -Raw|ConvertFrom-Json -AsHashtable}else{@{}}
    $names=@{}
    foreach($k in $index.Keys){$names[$index[$k].sku]=$k}
    $endpoint="$api/instructions?drive=1"
    if(!$ProvisionOnly){
        if(!$env:NOTION_TOKEN){throw 'ERP 未連線'}
        $before=Invoke-RestMethod $endpoint -Headers $headers @argsHttp
        if($before.format -ne 'wi-drive-v1'){throw '無法核對現行索引'}
        foreach($r in $before.rows){
            if(!$index[$r.id] -or $index[$r.id].folder -cne $r.folder){throw '本機索引缺漏，請核對備份'}
        }
    }
    $list=@();$pendingItems=$items
    for($pass=0;$pass -lt 3;$pass++){
        $retry=@()
        foreach($m in $pendingItems){
            try{$list+=Sync-Assembly $m}
            catch{$retry+=$m;Write-Warning "$($m.sku) $($_.Exception.Message)"}
        }
        if(!$retry.Count -or $AuditOnly -or $pass -eq 2){break}
        $pendingItems=$retry
        Start-Sleep -Seconds 20
    }
    $failed=$retry.Count
    $changes=0
    if(!$ProvisionOnly){
        $remote=@{}
        foreach($r in $before.rows){$remote[$r.id]=$r}
        $delta=@($list|Where-Object {
            $prev=$remote[$_.id]
            !$prev -or $prev.sku -cne $_.sku -or $prev.folder -cne $_.folder -or ($prev.sections -join ',') -cne ($_.sections -join ',')
        })
        $changes=$delta.Count
        if($changes -and !$AuditOnly){
            $version=$before.version
            for($i=0;$i -lt $changes;$i+=25){
                $chunk=@($delta[$i..([Math]::Min($changes-1,$i+24))])
                $body=ConvertTo-Json -InputObject @{rows=$chunk;expected=$version} -Depth 6 -Compress
                $receipt=Invoke-RestMethod $endpoint -Headers $headers -Method Post -ContentType 'application/json; charset=utf-8' -Body $body @argsHttp
                $version=$receipt.version
            }
            $after=Invoke-RestMethod $endpoint -Headers $headers @argsHttp
            foreach($r in $after.rows){$remote[$r.id]=$r}
            foreach($r in $delta){
                $p=$remote[$r.id]
                if(!$p -or $p.folder -cne $r.folder -or $p.sku -cne $r.sku -or ($p.sections -join ',') -cne ($r.sections -join ',')){throw '寫後核對失敗'}
            }
        }
    }
    Write-Output "Eligible $($items.Count), verified $($list.Count), created $script:created, index delta $changes, failures $failed"
    if($failed -or ($AuditOnly -and $changes)){throw '部分資料夾尚待核對'}
}
if($MyInvocation.InvocationName -ne '.'){
    [void][IO.Directory]::CreateDirectory($StatePath)
    $script:created=0
    $lock=[IO.File]::Open((Join-Path $StatePath 'sync.lock'),'OpenOrCreate','ReadWrite','None')
    try{Invoke-DriveSync}
    finally{$lock.Dispose()}
}
