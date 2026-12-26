import type { ClientSurface } from 'claude-code'

type Props = { id: string; name: string; color: string }

/** A friend's pointer on a message. It reacts once when yours reaches it, then rests until they part. */
export default function Pointer({ id, name, color }: Props, surface: ClientSurface<{ isTouched: boolean }>) {
  const { Box, Text } = surface.elements
  if (surface.state === undefined) surface.setState({ isTouched: false })
  surface.onPointer(e => {
    if (e.type === 'enter') {
      surface.setState({ isTouched: true })
      surface.post({ touched: id })
    }
    if (e.type === 'leave') surface.setState({ isTouched: false })
  })
  return (
    <Box>
      <Text color={color}>◤</Text>
      <Text backgroundColor={color} color="#ffffff"> {name}{surface.state?.isTouched ? ' ✦' : ''} </Text>
    </Box>
  )
}
