import OutboundModeSwitcher from './outbound-mode-switcher'
import SysproxySwitcher from './sysproxy-switcher'
import TunSwitcher from './tun-switcher'
import ProfileCard from './profile-card'
import ProxyCard from './proxy-card'
import ConnCard from './conn-card'
import LogCard from './log-card'
import MihomoCoreCard from './mihomo-core-card'
import NetworkCard from './network-card'
import { SiderNavigationProvider } from './sider-navigation'

const SIDER_CARDS = [
  { key: 'sysproxy', Component: SysproxySwitcher },
  { key: 'tun', Component: TunSwitcher },
  { key: 'proxy', Component: ProxyCard },
  { key: 'profile', Component: ProfileCard },
  { key: 'connection', Component: ConnCard },
  { key: 'mihomo', Component: MihomoCoreCard },
  { key: 'log', Component: LogCard },
  { key: 'network', Component: NetworkCard }
]

const SiderContent: React.FC = () => {
  return (
    <SiderNavigationProvider>
      <div className="mt-2 mx-2">
        <OutboundModeSwitcher />
      </div>
      <div style={{ overflowX: 'clip' }}>
        <div className="grid grid-cols-2 gap-2 m-2">
          {SIDER_CARDS.map(({ key, Component }) => (
            <Component key={key} />
          ))}
        </div>
      </div>
    </SiderNavigationProvider>
  )
}

export default SiderContent
