import { use } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import { LineChart } from 'echarts/charts'
import {
  GridComponent, MarkAreaComponent, MarkLineComponent, MarkPointComponent, TooltipComponent, LegendComponent,
} from 'echarts/components'

use([CanvasRenderer, LineChart, GridComponent, MarkAreaComponent, MarkLineComponent, MarkPointComponent, TooltipComponent, LegendComponent])
