// Notification recovery is independent of message history, unread state and delivery acknowledgments.
use crate::{chat::group_id, public_catalog::asset_id};
use chrono::DateTime;
use serde_json::{json,Value};
use std::collections::{HashSet,VecDeque};
const WINDOW_MS:i64=120_000;
const EARLY_MS:i64=6_000;

#[derive(Default)]
pub struct Effects{
    recovery:bool,
    floor:Option<i64>,
    seen:HashSet<(&'static str,String)>,
    order:VecDeque<(&'static str,String)>,
}
impl Effects{
    pub fn floor(&self)->Option<i64>{self.floor}
    pub fn recover(&mut self){self.recovery=true;}
    pub fn collect(&mut self,data:&Value,rows:&[Value],visible:bool)->Vec<Value>{
        let Some(server)=data["serverTime"].as_i64()else{return Vec::new();};
        if self.recovery||data["sync"]["reset"]==true {
            self.floor=Some(self.floor.unwrap_or(0).max(server));
            self.recovery=false;
        }
        let mut effects=Vec::new();
        let every=rows.iter().chain(["recentHearts","recentKnocks","recentConfirmations"].into_iter()
            .flat_map(|key|data[key].as_array().into_iter().flatten().take(60)))
            .chain(data["recentReminders"].as_array().into_iter().flatten().take(60).filter(|row|row["gameNotice"]==true));
        for row in every{
            let Some(id)=row["id"].as_str().filter(|id|asset_id(id))else{continue;};
            if !row["social"].is_null()||row["gameResult"]==true{continue;}
            let group=row["conversationId"].as_str().and_then(group_id).is_some();
            let (kind,timestamp,ttl)=match (row["sender"].as_str(),row["kind"].as_str()){
                (Some("pet"),Some("reminder")) if !group=>("confirmation",&row["confirmedAt"],1_600),
                (Some("admin"),Some("heart")) if !group=>("heart",&row["createdAt"],WINDOW_MS),
                (Some("admin"),Some("knock")) if !group=>("knock",&row["createdAt"],WINDOW_MS),
                (Some("admin"),Some("text")) if row["interaction"]=="knock"&&!group=>("knock",&row["createdAt"],WINDOW_MS),
                (Some("admin"),Some("text")) if row["interaction"]=="football"&&row["footballReplied"]!=true&&row["conversationId"].as_str().is_some_and(crate::chat::football_conversation)=>("football",&row["createdAt"],WINDOW_MS),
                (Some("admin"),Some("text")) if row["interaction"].is_null()=>("text",&row["createdAt"],WINDOW_MS),
                (Some("admin"),Some("reminder")) if row["gameNotice"]==true && row["confirmedAt"].is_null()=>("interaction",&row["createdAt"],WINDOW_MS),
                (Some("admin"),Some("reminder")) if group=>("text",&row["createdAt"],WINDOW_MS),
                _=>continue
            };
            let Some(at)=timestamp.as_str().and_then(|value|DateTime::parse_from_rfc3339(value).ok()).map(|d|d.timestamp_millis())else{continue;};
            let age=server.saturating_sub(at);
            if self.floor.is_some_and(|floor|at<=floor)||!(-EARLY_MS..WINDOW_MS).contains(&age){continue;}
            let key=(kind,id.into());
            if !self.seen.insert(key.clone()){continue;}
            self.order.push_back(key);
            if self.order.len()>1024{
                if let Some(old)=self.order.pop_front(){self.seen.remove(&old);}
            }
            if visible{
                let mut effect=json!({"kind":kind,"id":id,"ttlMs":(WINDOW_MS-age.max(0)).min(ttl)});
                if kind=="football"{
                    effect["conversationId"]=row["conversationId"].clone();
                    effect["returned"]=json!(row["footballReplyTo"].as_str().is_some_and(asset_id));
                    let name:String=row["senderName"].as_str().unwrap_or("").chars().filter(|ch|!ch.is_control()).take(32).collect();
                    effect["senderName"]=json!(name);
                }
                effects.push(effect);
            }
        }
        effects
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    const NOW:i64=1_767_225_602_000;
    fn row(id:u32,kind:&str,at:&str)->Value{
        json!({"id":format!("{id:024x}"),"kind":kind,"sender":"admin","createdAt":at})
    }
    #[test]
    fn recovery_and_reset_keep_old_animations_quiet_without_consuming_future_rows(){
        let mut state=Effects::default();
        let old=row(1,"heart","2026-01-01T00:00:01.000Z");
        state.recover();
        assert!(state.collect(&json!({"serverTime":NOW}),&[old.clone()],true).is_empty());
        let new=row(2,"heart","2026-01-01T00:00:03.000Z");
        let events=state.collect(&json!({"serverTime":NOW+1000}),&[old,new.clone()],true);
        assert_eq!(events.len(),1);
        assert_eq!(events[0]["kind"],"heart");
        assert!(state.collect(&json!({"serverTime":NOW+1000}),&[new],true).is_empty());
        let reset=row(3,"text","2026-01-01T00:00:04.000Z");
        assert!(state.collect(&json!({"serverTime":NOW+3000,"sync":{"reset":true}}),&[reset],true).is_empty());
    }
    #[test]
    fn tagged_private_and_group_game_reminders_route_once_without_reclassifying_other_events(){
        let mut direct=row(1,"reminder","2026-01-01T00:00:01.000Z");
        direct["gameNotice"]=json!(true);
        let mut group=row(2,"reminder","2026-01-01T00:00:01.000Z");
        group["gameNotice"]=json!(true);
        group["conversationId"]=json!("pet-group:0123456789abcdef01234567");
        let mut normal=row(3,"reminder","2026-01-01T00:00:01.000Z");
        normal["text"]=json!("邀请你下一局五子棋，到「互动」查看。");
        let mut flower=row(4,"reminder","2026-01-01T00:00:01.000Z");
        flower["social"]=json!("visit");
        flower["gameNotice"]=json!(true);
        let data=json!({"serverTime":NOW,"recentReminders":[direct.clone(),normal,flower]});
        let mut effects=Effects::default();
        let got=effects.collect(&data,&[group,direct],true);
        assert_eq!(got.len(),2);
        assert!(got.iter().all(|event|event["kind"]=="interaction"));
        assert!(effects.collect(&data,&[],true).is_empty());
    }
    #[test]
    fn group_reminders_use_the_normal_incoming_message_path_once(){
        let mut reminder=row(1,"reminder","2026-01-01T00:00:01.000Z");
        reminder["conversationId"]=json!("pet-group:0123456789abcdef01234567");
        let mut effects=Effects::default();
        let data=json!({"serverTime":NOW});
        let got=effects.collect(&data,&[reminder.clone()],true);
        assert_eq!(got.len(),1);
        assert_eq!(got[0]["kind"],"text");
        assert!(effects.collect(&data,&[reminder],true).is_empty());
    }
    #[test]
    fn football_effects_only_show_a_valid_pending_direct_turn_once(){
        let mut pass=row(8,"text","2026-01-01T00:00:01.000Z");
        pass["interaction"]=json!("football");
        pass["conversationId"]=json!(format!("pet-friends:{}:{}", "a".repeat(24), "b".repeat(24)));
        pass["senderName"]=json!("阿甲");
        let mut legacy=pass.clone();
        legacy["id"]=json!("d".repeat(24));
        legacy["conversationId"]=json!(format!("{}:jingjing","b".repeat(24)));
        let mut answered=pass.clone(); answered["id"]=json!("c".repeat(24)); answered["footballReplied"]=json!(true);
        let mut group=pass.clone(); group["id"]=json!("e".repeat(24)); group["conversationId"]=json!(format!("pet-group:{}", "a".repeat(24)));
        let mut effects=Effects::default();
        let data=json!({"serverTime":NOW});
        let result=effects.collect(&data,&[pass.clone(),legacy.clone(),answered,group],true);
        assert_eq!(result.len(),2);
        assert_eq!(result[1]["conversationId"],legacy["conversationId"]);
        assert_eq!(result[0]["kind"],"football");
        assert_eq!(result[0]["conversationId"],pass["conversationId"]);
        assert_eq!(result[0]["senderName"],"阿甲");
        assert!(effects.collect(&data,&[pass],true).is_empty());
    }
    #[test]
    fn knock_formats_are_routed_once_and_text_is_not_guessed() {
        let mut tagged=row(1,"text","2026-01-01T00:00:01.000Z");
        tagged["interaction"]=json!("knock");
        let legacy=row(2,"knock","2026-01-01T00:00:01.000Z");
        let text=row(3,"text","2026-01-01T00:00:01.000Z");
        let events=Effects::default().collect(&json!({"serverTime":NOW,"recentKnocks":[tagged.clone()]}),&[tagged,legacy,text],true);
        assert_eq!(events.iter().map(|fx|fx["kind"].as_str().unwrap()).collect::<Vec<_>>(),["knock","knock","text"]);
    }
    #[test]
    fn classifies_delivery_without_group_hearts_or_own_text_and_drops_hidden_effects(){
        let mut group=row(1,"heart","2026-01-01T00:00:01.000Z");
        group["conversationId"]=json!("pet-group:0123456789abcdef01234567");
        let mut knock=row(2,"text","2026-01-01T00:00:01.000Z");
        knock["interaction"]=json!("knock");
        let mut own=row(3,"reminder","2025-12-31T23:45:00.000Z");
        own["sender"]=json!("pet");
        own["confirmedAt"]=json!("2026-01-01T00:00:01.000Z");
        let text=row(4,"text","2026-01-01T00:00:01.000Z");
        let mut state=Effects::default();
        let effects=state.collect(&json!({"serverTime":NOW,"recentConfirmations":[own]}),&[group,knock,text.clone()],true);
        assert_eq!(effects.iter().map(|fx|fx["kind"].as_str().unwrap()).collect::<Vec<_>>(),["knock","text","confirmation"]);
        let heart=row(5,"heart","2026-01-01T00:00:01.000Z");
        assert!(state.collect(&json!({"serverTime":NOW}),&[heart.clone()],false).is_empty());
        assert!(state.collect(&json!({"serverTime":NOW}),&[heart],true).is_empty());
    }
}
