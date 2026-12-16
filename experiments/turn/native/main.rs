use std::io::{self, BufRead};

fn main() {
    let mut lines = io::stdin().lock().lines();
    let steps = std::env::args().nth(1).unwrap().parse().unwrap();
    let mut turn = turn_probe::start(steps, &lines.next().unwrap().unwrap()).unwrap();
    for receipt in lines {
        println!("{}", turn.step_json(&receipt.unwrap()).unwrap());
    }
}
