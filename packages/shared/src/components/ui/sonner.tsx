import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { Toaster as Sonner, type ToasterProps } from "sonner"

const Toaster = ({ style, toastOptions, className, icons, ...props }: ToasterProps) => {
  return (
    <Sonner
      theme="dark"
      richColors
      closeButton
      className={`toaster group ${className ?? ''}`}
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
        ...icons,
      }}
      style={
        {
          // 主题变量是裸 HSL 通道，直接传给 Sonner 会得到非法颜色。这里用完整色值。
          "--normal-bg": "#151322",
          "--normal-text": "#f4f4f9",
          "--normal-border": "#726c9d",
          "--success-bg": "#151322",
          "--success-text": "#f4f4f9",
          "--success-border": "#34d399",
          "--info-bg": "#151322",
          "--info-text": "#f4f4f9",
          "--info-border": "#7dd3fc",
          "--warning-bg": "#151322",
          "--warning-text": "#f4f4f9",
          "--warning-border": "#fbbf24",
          "--error-bg": "#151322",
          "--error-text": "#f4f4f9",
          "--error-border": "#f87171",
          "--border-radius": "10px",
          width: 'min(360px, calc(100vw - 32px))',
          ...style,
        } as React.CSSProperties
      }
      toastOptions={{
        ...toastOptions,
        closeButtonAriaLabel: toastOptions?.closeButtonAriaLabel ?? '关闭状态提示',
        classNames: { ...toastOptions?.classNames, closeButton: `status-toast-close ${toastOptions?.classNames?.closeButton ?? ''}` },
        style: { borderWidth: 2, width: '100%', paddingRight: 34, boxShadow: '0 8px 24px rgba(0,0,0,0.45)', ...toastOptions?.style },
      }}
      {...props}
    />
  )
}

export { Toaster }
