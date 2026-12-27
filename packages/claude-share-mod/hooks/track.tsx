import type { ClientSurface } from 'claude-code'

/** A clear sheet over one message. It says where the pointer is, a few times a second at most, and when it is clicked. */
export default function Track({ k }: { k: string }, surface: ClientSurface<{ at: number }>) {
  const { Box, Text } = surface.elements
  if (surface.state === undefined) surface.setState({ at: 0 })
  surface.onPointer(e => {
    const x = Math.min(1, Math.max(0, e.x / Math.max(1, surface.columns)))
    const y = Math.min(1, Math.max(0, e.y / Math.max(1, surface.rows)))
    if (e.type === 'down') surface.post({ chosen: k })
    else if (e.type === 'leave') surface.post({ point: null })
    else if (e.type === 'enter' || e.type === 'move') {
      const spot = Math.round(x * 12) * 100 + Math.round(y * 12)
      if (spot === surface.state?.at) return
      surface.setState({ at: spot })
      surface.post({ point: { k, x, y } })
    }
  })
  return <Box width="100%" height="100%"><Text> </Text></Box>
}
