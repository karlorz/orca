import { useRef } from 'react'

const identity = (value: number) => value

export default { View: 'View', Text: 'Text' }
export const Easing = { bezier: () => identity }
export const ReduceMotion = { Never: 'never' }
export const cubicBezier = (...values: number[]) => `cubic-bezier(${values.join(',')})`
export const useAnimatedStyle = (read: () => object) => read()
export const useSharedValue = <T>(value: T) => useRef({ value }).current
export const runOnJS = <T>(callback: T): T => callback
export const withTiming = <T>(
  value: T,
  _options?: unknown,
  complete?: (finished: boolean) => void
): T => {
  complete?.(true)
  return value
}
export const withSpring = withTiming
