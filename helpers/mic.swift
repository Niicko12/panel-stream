// mic <parte-del-nombre> [status|mute|unmute]
// Silencia un micrófono a nivel de macOS (afecta a todas las apps: TikTok LIVE Studio, OBS, etc.)
import CoreAudio
import Foundation
func prop(_ sel: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal, _ el: UInt32 = kAudioObjectPropertyElementMain) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(mSelector: sel, mScope: scope, mElement: el) }
var addr = prop(kAudioHardwarePropertyDevices); var size: UInt32 = 0
AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size)
var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &ids)
let want = CommandLine.arguments.count > 1 ? CommandLine.arguments[1].lowercased() : ""
let action = CommandLine.arguments.count > 2 ? CommandLine.arguments[2] : "status"
func name(_ id: AudioDeviceID) -> String { var a = prop(kAudioObjectPropertyName); var n: Unmanaged<CFString>?; var s = UInt32(MemoryLayout<CFString?>.size); AudioObjectGetPropertyData(id, &a, 0, nil, &s, &n); return (n?.takeRetainedValue() as String?) ?? "" }
func hasInput(_ id: AudioDeviceID) -> Bool { var a = prop(kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput); var s: UInt32 = 0; AudioObjectGetPropertyDataSize(id, &a, 0, nil, &s); return s > 0 }
guard let dev = ids.first(where: { hasInput($0) && name($0).lowercased().contains(want) }) else { print("{\"ok\":false,\"error\":\"no encontrado\"}"); exit(1) }
// Usa la propiedad Mute si existe; si no, el volumen de entrada (guardando el anterior)
var muteA = prop(kAudioDevicePropertyMute, kAudioObjectPropertyScopeInput)
var volA = prop(kAudioDevicePropertyVolumeScalar, kAudioObjectPropertyScopeInput)
let useMute = AudioObjectHasProperty(dev, &muteA)
var settable: DarwinBoolean = false
if useMute { AudioObjectIsPropertySettable(dev, &muteA, &settable) }
let saveFile = NSHomeDirectory() + "/.panel-stream-mic-vol"
func getMuted() -> Bool {
  if useMute && settable.boolValue { var v: UInt32 = 0; var s = UInt32(4); AudioObjectGetPropertyData(dev, &muteA, 0, nil, &s, &v); return v != 0 }
  var v: Float32 = 1; var s = UInt32(4); AudioObjectGetPropertyData(dev, &volA, 0, nil, &s, &v); return v < 0.001 }
func setMuted(_ m: Bool) {
  if useMute && settable.boolValue { var v: UInt32 = m ? 1 : 0; AudioObjectSetPropertyData(dev, &muteA, 0, nil, 4, &v); return }
  if m { var cur: Float32 = 1; var s = UInt32(4); AudioObjectGetPropertyData(dev, &volA, 0, nil, &s, &cur); if cur > 0.001 { try? String(cur).write(toFile: saveFile, atomically: true, encoding: .utf8) }; var z: Float32 = 0; AudioObjectSetPropertyData(dev, &volA, 0, nil, 4, &z) }
  else { var v: Float32 = Float32((try? String(contentsOfFile: saveFile, encoding: .utf8)).flatMap { Float32($0) } ?? 0.8); AudioObjectSetPropertyData(dev, &volA, 0, nil, 4, &v) }
}
if action == "mute" { setMuted(true) } else if action == "unmute" { setMuted(false) }
print("{\"ok\":true,\"device\":\"\(name(dev))\",\"muted\":\(getMuted()),\"method\":\"\(useMute && settable.boolValue ? "mute" : "volume")\"}")
