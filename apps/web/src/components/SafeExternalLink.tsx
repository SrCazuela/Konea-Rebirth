// Los enlaces externos se comprueban antes de permitir su apertura desde el perfil o el feed.

import type { ComponentPropsWithoutRef } from 'react'
import { safeExternalUrl } from '../api/uploads'

type SafeExternalLinkProps = Omit<
  ComponentPropsWithoutRef<'a'>,
  'href' | 'rel' | 'target'
> & {
  href: string | null | undefined
}

// Un enlace inseguro no se renderiza; los válidos abren otra pestaña sin darle acceso a la original.
export function SafeExternalLink({
  href,
  children,
  ...props
}: SafeExternalLinkProps) {
  const safeUrl = safeExternalUrl(href)
  if (!safeUrl) return null

  return (
    <a {...props} href={safeUrl} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
}
