import { useState } from 'react'
import { avatarInitials } from '../lib/avatar.ts'

export interface AvatarProps {
  name: string
  objectUrl: string | null
  size?: number
  className?: string
}

export function Avatar({ name, objectUrl, size = 32, className = '' }: AvatarProps) {
  const [failed, setFailed] = useState(false)
  const [prevUrl, setPrevUrl] = useState(objectUrl)
  if (objectUrl !== prevUrl) {
    setPrevUrl(objectUrl)
    setFailed(false)
  }

  if (objectUrl && !failed) {
    return (
      <img
        src={objectUrl}
        alt={`${name} avatar`}
        className={`avatar-image ${className}`}
        width={size}
        height={size}
        onError={() => setFailed(true)}
        style={{ width: size, height: size }}
      />
    )
  }

  return (
    <span
      className={`avatar-initials ${className}`}
      aria-label={`${name} avatar`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}
    >
      {avatarInitials(name)}
    </span>
  )
}
