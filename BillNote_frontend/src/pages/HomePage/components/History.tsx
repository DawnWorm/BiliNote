import NoteHistory from '@/pages/HomePage/components/NoteHistory.tsx'
import BatchBoard from '@/pages/HomePage/components/BatchBoard.tsx'
import { useTaskStore } from '@/store/taskStore'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs.tsx'
import { ScrollArea } from '@/components/ui/scroll-area.tsx'
const History = () => {
  const currentTaskId = useTaskStore(state => state.currentTaskId)
  const setCurrentTask = useTaskStore(state => state.setCurrentTask)
  return (
    <div className={'flex h-full w-full flex-col gap-2 px-2.5 py-1.5'}>
      <Tabs defaultValue="history" className="flex h-full min-h-0 w-full flex-col">
        <TabsList className="w-full">
          <TabsTrigger value="history" className="flex-1">生成历史</TabsTrigger>
          <TabsTrigger value="batch" className="flex-1">批量看板</TabsTrigger>
        </TabsList>
        <TabsContent value="history" className="min-h-0 flex-1">
          <ScrollArea className="w-full sm:h-[440px] md:h-[680px] lg:h-full">
            <NoteHistory onSelect={setCurrentTask} selectedId={currentTaskId} />
          </ScrollArea>
        </TabsContent>
        <TabsContent value="batch" className="min-h-0 flex-1">
          <ScrollArea className="w-full sm:h-[440px] md:h-[680px] lg:h-full">
            <BatchBoard />
          </ScrollArea>
        </TabsContent>
      </Tabs>
    </div>
  )
}

export default History
