import { use } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import { LineChart, ScatterChart } from 'echarts/charts'
import {
  GridComponent, MarkAreaComponent, MarkLineComponent, MarkPointComponent, TooltipComponent, LegendComponent,
} from 'echarts/components'

use([CanvasRenderer, LineChart, ScatterChart, GridComponent, MarkAreaComponent, MarkLineComponent, MarkPointComponent, TooltipComponent, LegendComponent])
