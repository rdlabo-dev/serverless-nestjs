use agent_inside::Turn;
use std::io::{self, BufRead};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut lines = io::stdin().lock().lines();
    let steps = std::env::args()
        .nth(1)
        .ok_or("missing step limit")?
        .parse()?;
    let catalog = lines.next().ok_or("missing catalog")??;
    let mut turn = Turn::open(steps, &catalog)?;
    for line in lines {
        println!("{}", turn.step(&line?)?);
    }
    turn.close();
    Ok(())
}
