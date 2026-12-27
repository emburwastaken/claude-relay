import type { ClientSurface } from 'claude-code'

/** The other person's pointer and reactions on a message. */
export default function Cursor({ name, color }: { name: string; color: string }, surface: ClientSurface<null>) {
  const { Box, Text } = surface.elements
  return <Box><Text color={color}>◤</Text><Text backgroundColor={color} color="#ffffff"> {name} </Text></Box>
}
