import { FC } from 'react'
import Lottie from 'lottie-react'
import loadingJson from '@/assets/Lottie/loading.json'

const Loading: FC = () => {
  return (
    <div className="lottie-art flex items-center justify-center">
      <Lottie animationData={loadingJson} loop autoplay style={{ width: 150, height: 150 }} />
    </div>
  )
}

export default Loading
