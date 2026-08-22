import { ReactNode } from 'react'
import { ErrorBoundary, FallbackProps } from 'react-error-boundary'
import { useTranslation } from 'react-i18next'

const ErrorFallback = ({ error }: FallbackProps): React.ReactElement => {
  const { t } = useTranslation()
  const errorMessage = error instanceof Error ? error.message : String(error)
  const errorStack = error instanceof Error ? (error.stack ?? '') : ''

  return (
    <div className="p-4 text-foreground">
      <h2 className="my-2 text-lg font-bold">{t('common.error.appCrash')}</h2>

      <button
        type="button"
        className="mr-2 inline-flex h-8 items-center rounded-md bg-primary/20 px-3 text-sm text-primary transition-colors hover:bg-primary/30"
        onClick={() => window.open('https://github.com/Yonch404/clash-lite/issues/new/choose')}
      >
        GitHub
      </button>

      <button
        type="button"
        className="inline-flex h-8 items-center rounded-md bg-default px-3 text-sm transition-colors hover:bg-default-200"
        onClick={() =>
          void navigator.clipboard.writeText('```\n' + errorMessage + '\n' + errorStack + '\n```')
        }
      >
        {t('common.error.copyErrorMessage')}
      </button>

      <p className="my-2">{errorMessage}</p>

      <details title="Error Stack">
        <summary>Error Stack</summary>
        <pre>{errorStack}</pre>
      </details>
    </div>
  )
}

interface Props {
  children?: ReactNode
}

const BaseErrorBoundary = (props: Props): React.ReactElement => {
  return <ErrorBoundary FallbackComponent={ErrorFallback}>{props.children}</ErrorBoundary>
}

export default BaseErrorBoundary
