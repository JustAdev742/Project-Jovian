// Which functions of a program a match server may answer for (see turn() in machine.mjs): places counted from where the
// program begins, by the moment it was made, which every Windows program has written in it. Found by Nova's match server
// itself (Project-Reboot-DLL, patterns.h), on real Windows, in the version named here.
export const TURNS = {
  0x5a2714e6: [ // 1.10
    0xdcac00, // UObject::ProcessEvent
    0x1ad79b0, // UNetDriver::TickFlush
    0x19be760, // AGameSession::KickPlayer
    0x71d920, // a player whose place in the match could not be checked
    0x7291b0, // the reservation that a player should have made
    0x1ab63a0, // FNetViewer: what a player looks at
    0x9b3d10, // what reloading a weapon costs
    0x2c84b10, // a picture of the network's state, which a match server never draws
    0x1d4d5f0, 0x1abf230, // joining without a key (letin.h)
  ],
};

export function turns(file, base) {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength), pe = v.getUint32(0x3c, true);
  return (TURNS[v.getUint32(pe + 8, true)] ?? []).map((n) => base + n);
}
