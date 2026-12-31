import { EpicPlaceholder } from "../EpicPlaceholder.tsx";

export default function SummaryView(props: { epicId: string }) {
  return <EpicPlaceholder epicId={props.epicId} view="Summary" />;
}
