# Run under the same Windows account as the intended desktop client.
$ErrorActionPreference = 'Stop'
$name = 'TempKit.G5.Probe.' + [Guid]::NewGuid().ToString('N')
$options = [IO.Pipes.PipeOptions]::CurrentUserOnly -bor [IO.Pipes.PipeOptions]::Asynchronous
$server = [IO.Pipes.NamedPipeServerStream]::new($name, 'InOut', 1, 'Byte', $options)
$client = [IO.Pipes.NamedPipeClientStream]::new('.', $name, 'InOut', 'Asynchronous')
try {
    $accept = $server.WaitForConnectionAsync()
    $client.Connect(3000)
    if (-not $accept.Wait(3000)) { throw 'Timed out waiting for pipe accept' }
    $sent = [byte[]]@(71)
    $received = [byte[]]@(0)
    $read = $server.ReadAsync($received, 0, 1)
    $write = $client.WriteAsync($sent, 0, 1)
    if (-not $write.Wait(3000)) { throw 'Timed out writing probe byte' }
    if (-not $read.Wait(3000)) { throw 'Timed out reading probe byte' }
    if ($read.Result -ne 1 -or $received[0] -ne 71) { throw 'Probe byte mismatch' }
    Write-Output 'Current-user local pipe transferred probe byte'
} finally {
    $client.Dispose()
    $server.Dispose()
}
